#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import ts from "typescript";
import { fromRoot, packagesByLayer, slash } from "./lib/editor-ast.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const CSS_BASELINE_PATH = "scripts/package-css-baseline.json";

export const CSS_RULES = [
  "layer-membership",
  "global-element-reset",
  "selector-prefix",
  "raw-color",
  "raw-spacing",
  "raw-font-size",
  "raw-border-radius",
  "token-reference",
  "reduced-motion",
  "fs-selector-reservation",
  "legacy-mui-selector"
];

const CSS_RULE_SET = new Set(CSS_RULES);

const LAYER_ALLOWLIST = {
  F1_TOKEN: new Set(["nt.tokens"]),
  F1: new Set(["nt.tokens", "nt.components", "nt.overrides"]),
  F2: new Set(["nt.editors", "nt.overrides"]),
  F3: new Set(["nt.editors", "nt.overrides"])
};

const SPACING_PROPS = new Set([
  "padding", "padding-top", "padding-right", "padding-bottom", "padding-left",
  "padding-inline", "padding-block", "padding-inline-start", "padding-inline-end",
  "padding-block-start", "padding-block-end",
  "margin", "margin-top", "margin-right", "margin-bottom", "margin-left",
  "margin-inline", "margin-block", "margin-inline-start", "margin-inline-end",
  "margin-block-start", "margin-block-end",
  "gap", "row-gap", "column-gap", "grid-gap", "grid-row-gap", "grid-column-gap"
]);

const RADIUS_PROPS = new Set([
  "border-radius",
  "border-top-left-radius", "border-top-right-radius",
  "border-bottom-left-radius", "border-bottom-right-radius",
  "border-start-start-radius", "border-start-end-radius",
  "border-end-start-radius", "border-end-end-radius"
]);

const NON_COLOR_PROPS = new Set([
  "content", "font-family", "animation", "animation-name", "transition",
  "transition-property", "grid-template-areas", "counter-reset", "counter-increment"
]);

const STANDALONE_ROOT_OR_HOST =
  /^:(?:root|host)(?:\([^)]*\))?(?:(?:\.[A-Za-z_-][A-Za-z0-9_-]*|\[[^\]]*\]|:[a-z-]+(?:\([^)]*\))?))*$/i;
const BARE_ELEMENT_PART =
  /^(?:\*|[a-z][a-z0-9-]*)(?:::[a-z-]+|:[a-z-]+(?:\([^)]*\))?)*$/i;
const CLASS_SELECTOR_PATTERN = /\.([A-Za-z_-][A-Za-z0-9_-]*)/g;
const HEX_COLOR_PATTERN = /#[0-9a-f]{3,8}\b/gi;
const FUNC_COLOR_PATTERN = /\b(?:rgba?|hsla?|oklch|oklab|lab|lch|hwb)\s*\(/gi;
const NON_ZERO_PX_REM_PATTERN = /(?:^|[\s,/()])(-?\d*\.?\d+)(px|rem)\b/gi;
const UNCONSTRAINED_REDUCED_MOTION_BRANCH =
  /^(?:(?:all|screen)\s+and\s+)?\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)$/i;

function isUnconstrainedReducedMotionMedia(prelude) {
  const query = prelude.replace(/^@media\b/i, "").trim();
  if (!query) { return false; }
  return query
    .split(",")
    .some((branch) => UNCONSTRAINED_REDUCED_MOTION_BRANCH.test(branch.trim().replace(/\s+/g, " ")));
}

function stripComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

function stripStrings(text) {
  return text.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, '""');
}

function isNormalizedRelPath(path) {
  return typeof path === "string" &&
    path.length > 0 &&
    !path.includes("\\") &&
    !path.startsWith("./") &&
    !path.startsWith("/") &&
    !path.includes("//");
}

function normalizeSelector(sel) {
  return sel.trim().replace(/\s+/g, " ");
}

function inferPackageSlug(filePath, packageDir) {
  const norm = slash(packageDir ?? filePath);
  const match = norm.match(/(?:^|\/)packages\/([^/]+)/);
  if (!match) { return undefined; }
  const dirName = match[1];
  if (dirName.endsWith("-editor")) {
    return dirName.slice(0, -"-editor".length);
  }
  return dirName;
}

function allowedClassPrefixes(layer, packageSlug) {
  if (layer === "FS") { return ["nt-stage-"]; }
  if (layer === "F1") { return ["nt-"]; }
  if (layer === "F2") {
    return packageSlug === "editor-kit" ? ["nt-editor-kit-", "nt-kit-"] : [`nt-${packageSlug ?? "kit"}-`];
  }
  if (layer === "F3" && packageSlug) {
    return [`nt-${packageSlug}-`];
  }
  return ["nt-"];
}

function isGlobalElementReset(selector) {
  const norm = normalizeSelector(selector);
  if (!norm || STANDALONE_ROOT_OR_HOST.test(norm)) { return false; }
  // Scoped by any class, id, or non-root attribute selector -> not a bare global reset.
  if (/[.#]/.test(norm)) { return false; }
  // Strip leading `:root` / `:host` combinators (`:root button`, `:host > input`).
  const stripped = norm.replace(/^:(?:root|host)(?:\([^)]*\))?\s*(?:[>+~]\s*)?/i, "").trim();
  if (!stripped) { return false; }
  // Split by combinators and check if every compound targets only bare elements / `*`.
  const parts = stripped.split(/\s*[>+~]\s*|\s+/).filter(Boolean);
  return parts.length > 0 && parts.every((part) => BARE_ELEMENT_PART.test(part));
}

/**
 * Balanced-brace CSS block parser (zero external deps).
 */
function parseCssBlocks(css) {
  const blocks = [];
  let i = 0;
  let preludeStart = 0;
  const len = css.length;
  while (i < len) {
    const ch = css[i];
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i++;
      while (i < len && css[i] !== quote) {
        if (css[i] === "\\") { i++; }
        i++;
      }
      i++;
      continue;
    }
    if (ch === ";") {
      const stmt = css.slice(preludeStart, i).trim();
      if (stmt) { blocks.push({ kind: "statement", prelude: stmt, body: "" }); }
      i++;
      preludeStart = i;
      continue;
    }
    if (ch === "{") {
      const prelude = css.slice(preludeStart, i).trim();
      let depth = 1;
      const bodyStart = i + 1;
      i++;
      while (i < len && depth > 0) {
        const c = css[i];
        if (c === '"' || c === "'") {
          const quote = c;
          i++;
          while (i < len && css[i] !== quote) {
            if (css[i] === "\\") { i++; }
            i++;
          }
          i++;
          continue;
        }
        if (c === "{") { depth++; }
        else if (c === "}") { depth--; }
        i++;
      }
      const body = css.slice(bodyStart, i - 1);
      blocks.push({ kind: "block", prelude, body });
      preludeStart = i;
      continue;
    }
    i++;
  }
  const tail = css.slice(preludeStart).trim();
  if (tail) { blocks.push({ kind: "statement", prelude: tail, body: "" }); }
  return blocks;
}

/**
 * Parse a rule body into `{ declarations: Array<{prop, value}>, nestedBlocks: Array<{prelude, body}> }`.
 */
function parseRuleBody(body) {
  const declarations = [];
  const nestedBlocks = [];
  let i = 0;
  let start = 0;
  let parenDepth = 0;
  const len = body.length;

  const pushDecl = (raw) => {
    const trimmed = raw.trim();
    if (!trimmed) { return; }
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
    if (colon <= 0) { return; }
    const prop = trimmed.slice(0, colon).trim().toLowerCase();
    const value = trimmed.slice(colon + 1).trim();
    if (prop && value) { declarations.push({ prop, value }); }
  };

  while (i < len) {
    const ch = body[i];
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i++;
      while (i < len && body[i] !== quote) {
        if (body[i] === "\\") { i++; }
        i++;
      }
      i++;
      continue;
    }
    if (ch === "(" || ch === "[") { parenDepth++; i++; continue; }
    if (ch === ")" || ch === "]") { parenDepth = Math.max(0, parenDepth - 1); i++; continue; }
    if (ch === ";" && parenDepth === 0) {
      pushDecl(body.slice(start, i));
      i++;
      start = i;
      continue;
    }
    if (ch === "{" && parenDepth === 0) {
      const prelude = body.slice(start, i).trim();
      let depth = 1;
      const bodyStart = i + 1;
      i++;
      while (i < len && depth > 0) {
        const c = body[i];
        if (c === '"' || c === "'") {
          const q = c;
          i++;
          while (i < len && body[i] !== q) {
            if (body[i] === "\\") { i++; }
            i++;
          }
          i++;
          continue;
        }
        if (c === "{") { depth++; }
        else if (c === "}") { depth--; }
        i++;
      }
      nestedBlocks.push({ kind: "block", prelude, body: body.slice(bodyStart, i - 1) });
      start = i;
      continue;
    }
    i++;
  }
  pushDecl(body.slice(start));
  return { declarations, nestedBlocks };
}

function splitSelectors(prelude) {
  const out = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < prelude.length; i++) {
    const c = prelude[i];
    if (c === "(" || c === "[") { depth++; }
    else if (c === ")" || c === "]") { depth = Math.max(0, depth - 1); }
    else if (c === "," && depth === 0) {
      const sel = prelude.slice(start, i).trim();
      if (sel) { out.push(sel); }
      start = i + 1;
    }
  }
  const tail = prelude.slice(start).trim();
  if (tail) { out.push(tail); }
  return out;
}

/**
 * Find every `var(--name, ...)` call in a CSS value (balanced parens) and return
 * `{ varNames: string[], strippedValidVars: string }`.
 */
function inspectCssVars(value, isValidVarName) {
  const varNames = [];
  let stripped = "";
  let i = 0;
  const len = value.length;
  while (i < len) {
    const idx = value.slice(i).search(/\bvar\s*\(/i);
    if (idx === -1) {
      stripped += value.slice(i);
      break;
    }
    const matchStart = i + idx;
    stripped += value.slice(i, matchStart);
    const openParen = value.indexOf("(", matchStart);
    let depth = 1;
    let j = openParen + 1;
    while (j < len && depth > 0) {
      const c = value[j];
      if (c === '"' || c === "'") {
        const q = c;
        j++;
        while (j < len && value[j] !== q) {
          if (value[j] === "\\") { j++; }
          j++;
        }
        j++;
        continue;
      }
      if (c === "(") { depth++; }
      else if (c === ")") { depth--; }
      j++;
    }
    const inner = value.slice(openParen + 1, j - 1);
    const nameMatch = inner.match(/^\s*(--[A-Za-z0-9_-]+)/);
    const varName = nameMatch ? nameMatch[1] : undefined;
    if (varName) {
      varNames.push(varName);
      if (isValidVarName(varName)) {
        stripped += "var(--token)";
      } else {
        stripped += value.slice(matchStart, j);
      }
    } else {
      stripped += value.slice(matchStart, j);
    }
    i = j;
  }
  return { varNames, stripped };
}

function hasNonZeroPxOrRem(text) {
  NON_ZERO_PX_REM_PATTERN.lastIndex = 0;
  let m;
  while ((m = NON_ZERO_PX_REM_PATTERN.exec(text)) !== null) {
    if (parseFloat(m[1]) !== 0) { return true; }
  }
  return false;
}

function countRawColorsInValue(value, isValidVarName) {
  const { stripped } = inspectCssVars(stripStrings(value), isValidVarName);
  let count = 0;
  HEX_COLOR_PATTERN.lastIndex = 0;
  const hexes = stripped.match(HEX_COLOR_PATTERN);
  if (hexes) { count += hexes.length; }

  // Check rgb()/rgba()/hsl()/hsla()/oklch()/oklab()/lab()/lch()/hwb() calls
  // unless their arguments are driven by a valid CSS token (`var(--token)`).
  let i = 0;
  while (i < stripped.length) {
    FUNC_COLOR_PATTERN.lastIndex = i;
    const match = FUNC_COLOR_PATTERN.exec(stripped);
    if (!match) { break; }
    const openParen = stripped.indexOf("(", match.index);
    let depth = 1;
    let j = openParen + 1;
    while (j < stripped.length && depth > 0) {
      if (stripped[j] === "(") { depth++; }
      else if (stripped[j] === ")") { depth--; }
      j++;
    }
    const args = stripped.slice(openParen + 1, j - 1);
    if (!args.includes("var(--token)")) {
      count++;
    }
    i = j;
  }
  return count;
}

function isActiveMotionDeclaration(prop, value) {
  const v = value.replace(/\s*!important\s*$/i, "").trim().toLowerCase();
  if (!v || v === "none" || v === "initial" || v === "unset" || v === "inherit" || v === "revert") {
    return null;
  }
  if (prop === "transition" || prop === "transition-duration") {
    if (/^none(?:\s|$)/.test(v)) { return null; }
    // Allow explicit 0s / 0ms with no non-zero duration tokens.
    if (/^0+(?:\.0+)?(?:m?s)?$/.test(v)) { return null; }
    return "transition";
  }
  if (prop === "animation" || prop === "animation-duration" || prop === "animation-name") {
    if (/^none(?:\s|$)/.test(v)) { return null; }
    if (prop !== "animation-name" && /^0+(?:\.0+)?(?:m?s)?$/.test(v)) { return null; }
    return "animation";
  }
  return null;
}

function reducedMotionDisables(declarations) {
  let disablesTransition = false;
  let disablesAnimation = false;
  let transitionImportant = false;
  let animationImportant = false;
  for (const { prop, value } of declarations) {
    const important = /!important\s*$/i.test(value);
    const v = value.replace(/\s*!important\s*$/i, "").trim().toLowerCase();
    if ((prop === "transition" && (v === "none" || /^0+(?:\.0+)?m?s?$/.test(v))) ||
        (prop === "transition-duration" && /^0+(?:\.0+)?m?s?$/.test(v))) {
      disablesTransition = true;
      if (important) { transitionImportant = true; }
    }
    if ((prop === "animation" && (v === "none" || /^0+(?:\.0+)?m?s?$/.test(v))) ||
        (prop === "animation-duration" && /^0+(?:\.0+)?m?s?$/.test(v)) ||
        (prop === "animation-name" && v === "none")) {
      disablesAnimation = true;
      if (important) { animationImportant = true; }
    }
  }
  return { disablesTransition, disablesAnimation, transitionImportant, animationImportant };
}

function compareSpecificity(a, b) {
  if (a[0] !== b[0]) { return a[0] - b[0]; }
  if (a[1] !== b[1]) { return a[1] - b[1]; }
  return a[2] - b[2];
}

function maxSpecificity(list) {
  return list.reduce((best, cur) => (compareSpecificity(cur, best) > 0 ? cur : best), [0, 0, 0]);
}

function computeSelectorSpecificity(selector) {
  const s = stripStrings(selector).trim();
  let a = 0;
  let b = 0;
  let c = 0;
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (/\s|>|\+|~|&/.test(ch)) { i++; continue; }
    if (ch === "*") { i++; continue; }
    if (ch === "#") {
      a++;
      i++;
      while (i < s.length && /[A-Za-z0-9_-]/.test(s[i])) { i++; }
      continue;
    }
    if (ch === ".") {
      b++;
      i++;
      while (i < s.length && /[A-Za-z0-9_-]/.test(s[i])) { i++; }
      continue;
    }
    if (ch === "[") {
      b++;
      let depth = 1;
      i++;
      while (i < s.length && depth > 0) {
        if (s[i] === "[") { depth++; }
        else if (s[i] === "]") { depth--; }
        i++;
      }
      continue;
    }
    if (ch === ":") {
      const isPseudoEl = s[i + 1] === ":";
      i += isPseudoEl ? 2 : 1;
      const nameStart = i;
      while (i < s.length && /[A-Za-z0-9_-]/.test(s[i])) { i++; }
      const name = s.slice(nameStart, i).toLowerCase();
      let arg = null;
      if (s[i] === "(") {
        const argStart = i + 1;
        let depth = 1;
        i++;
        while (i < s.length && depth > 0) {
          if (s[i] === "(") { depth++; }
          else if (s[i] === ")") { depth--; }
          i++;
        }
        arg = s.slice(argStart, i - 1);
      }
      if (isPseudoEl || name === "before" || name === "after" || name === "first-line" || name === "first-letter") {
        c++;
      } else if (name === "where") {
        // :where(...) always contributes 0 specificity.
      } else if ((name === "is" || name === "not" || name === "has") && arg !== null) {
        const inner = maxSpecificity(splitSelectors(arg).map(computeSelectorSpecificity));
        a += inner[0];
        b += inner[1];
        c += inner[2];
      } else {
        b++;
      }
      continue;
    }
    if (/[A-Za-z_-]/.test(ch)) {
      c++;
      while (i < s.length && /[A-Za-z0-9_-]/.test(s[i])) { i++; }
      continue;
    }
    i++;
  }
  return [a, b, c];
}

function selectorCoveredByOverride(targetSelector, overrideSelector) {
  if (overrideSelector === "*" || overrideSelector === targetSelector) { return true; }
  // Base selector (e.g. `.nt-foo`) matches state-qualified variants (`.nt-foo:hover`, `.nt-foo[data-open]`, `.nt-foo.active`);
  // actual cascade precedence is enforced separately via specificity & source order.
  if (targetSelector.startsWith(overrideSelector)) {
    const next = targetSelector[overrideSelector.length];
    if (next === ":" || next === "[" || next === ".") { return true; }
  }
  return false;
}

function overrideWinsCascade(entry, targetSelector, ov) {
  const disables = entry.kind === "transition" ? ov.disablesTransition : ov.disablesAnimation;
  if (!disables) { return false; }
  if (!selectorCoveredByOverride(targetSelector, ov.selector)) { return false; }
  const ovImportant = entry.kind === "transition" ? ov.transitionImportant : ov.animationImportant;
  if (entry.important && !ovImportant) { return false; }
  if (ovImportant && !entry.important) { return true; }
  const targetSpec = computeSelectorSpecificity(targetSelector);
  const cmp = compareSpecificity(ov.specificity, targetSpec);
  if (cmp > 0) { return true; }
  if (cmp === 0) { return ov.order > entry.order; }
  return false;
}

export function lintCssContent(filePath, cssText, { layer = "F3", packageDir, collectBlocks } = {}) {
  const counts = {};
  const bump = (rule, amount = 1) => {
    if (amount > 0) { counts[rule] = (counts[rule] ?? 0) + amount; }
  };
  const stripped = stripComments(cssText);
  const name = basename(filePath).toLowerCase();
  const isTokenFile = name === "tokens.css" || name === "vars.css" || name === "layers.css";
  const isFs = layer === "FS";
  const pkgSlug = inferPackageSlug(filePath, packageDir);
  const prefixes = allowedClassPrefixes(layer, pkgSlug);
  const allowedLayers = isFs
    ? null
    : layer === "F1"
      ? (isTokenFile ? LAYER_ALLOWLIST.F1_TOKEN : LAYER_ALLOWLIST.F1)
      : LAYER_ALLOWLIST[layer] ?? LAYER_ALLOWLIST.F3;

  const isValidTokenVarName = (varName) => {
    if (isFs) { return varName.startsWith("--nt-canvas-"); }
    if (layer === "F1") { return varName.startsWith("--nt-"); }
    return varName.startsWith("--nt-") && !varName.startsWith("--nt-canvas-");
  };

  const motionEntries = [];
  const reducedMotionOverrides = [];
  let ruleOrder = 0;

  function walkBlocks(blocks, insideAllowedLayer, inReducedMotion, inConstrainedMedia = false, parentSelectors = null) {
    for (const block of blocks) {
      if (block.kind === "statement") { continue; }
      const prelude = block.prelude;
      if (/^@(?:font-face|keyframes|-webkit-keyframes|property|counter-style)\b/i.test(prelude)) {
        continue;
      }
      if (/^@layer\b/i.test(prelude)) {
        const layerName = prelude.replace(/^@layer\s+/i, "").trim();
        const validLayer = !isFs && Boolean(allowedLayers?.has(layerName));
        if (!validLayer) {
          bump("layer-membership");
        }
        walkBlocks(parseCssBlocks(block.body), validLayer, inReducedMotion, inConstrainedMedia, parentSelectors);
        continue;
      }
      if (/^@media\b/i.test(prelude)) {
        const isUnconstrainedReduced = isUnconstrainedReducedMotionMedia(prelude);
        const nextConstrained = inConstrainedMedia || !isUnconstrainedReduced;
        const reduced = !nextConstrained && (inReducedMotion || isUnconstrainedReduced);
        walkBlocks(parseCssBlocks(block.body), insideAllowedLayer, reduced, nextConstrained, parentSelectors);
        continue;
      }
      if (/^@(?:supports|container|scope|starting-style)\b/i.test(prelude) || prelude.startsWith("@")) {
        walkBlocks(parseCssBlocks(block.body), insideAllowedLayer, inReducedMotion, inConstrainedMedia, parentSelectors);
        continue;
      }

      // Style rule
      // B2: FS stylesheets (e.g. packages/canvas-stage/src/stage.css) stay unlayered at source.
      if (!isFs && !insideAllowedLayer && !parentSelectors) {
        bump("layer-membership");
      }

      const rawSelectors = splitSelectors(prelude).map(normalizeSelector);
      const effectiveSelectors = parentSelectors
        ? rawSelectors.flatMap((child) =>
            parentSelectors.map((parent) =>
              child.includes("&") ? normalizeSelector(child.replaceAll("&", parent)) : normalizeSelector(`${parent} ${child}`)
            )
          )
        : rawSelectors;

      for (const selector of effectiveSelectors) {
        if (STANDALONE_ROOT_OR_HOST.test(selector)) { continue; }
        if (isGlobalElementReset(selector)) {
          bump("global-element-reset");
          continue;
        }
        CLASS_SELECTOR_PATTERN.lastIndex = 0;
        let cls;
        let sawClass = false;
        let sawPrefixed = false;
        while ((cls = CLASS_SELECTOR_PATTERN.exec(selector)) !== null) {
          sawClass = true;
          const className = cls[1];
          if (prefixes.some((p) => className.startsWith(p))) {
            sawPrefixed = true;
          }
          if (!isFs && className.startsWith("nt-stage-")) {
            bump("fs-selector-reservation");
          }
          if (/^Mui[A-Za-z0-9]*-/.test(className)) {
            bump("legacy-mui-selector");
          }
        }
        if (sawClass && !sawPrefixed && !(isTokenFile && /^\.(?:dark|light|soft)$/.test(selector))) {
          bump("selector-prefix");
        }
      }

      const currentOrder = ++ruleOrder;
      const { declarations, nestedBlocks } = parseRuleBody(block.body);

      if (inReducedMotion && !inConstrainedMedia) {
        const disabled = reducedMotionDisables(declarations);
        if (disabled.disablesTransition || disabled.disablesAnimation) {
          for (const sel of effectiveSelectors) {
            reducedMotionOverrides.push({
              selector: sel,
              specificity: computeSelectorSpecificity(sel),
              order: currentOrder,
              ...disabled
            });
          }
        }
      }

      // Collect declaration signatures for cross-editor duplicate detection (F2/F3, >= 3 decls).
      if (collectBlocks && !inReducedMotion && !isTokenFile && declarations.length >= 3) {
        const signature = declarations
          .map(({ prop, value }) => `${prop}:${value.replace(/\s+/g, " ").trim()}`)
          .sort()
          .join("; ");
        collectBlocks({ selector: effectiveSelectors.join(", "), signature });
      }

      for (const { prop, value } of declarations) {
        // Check FS `--nt-canvas-*` reservation in F2/F3 (declarations & var references).
        if (!isFs && layer !== "F1" && prop.startsWith("--nt-canvas-")) {
          bump("fs-selector-reservation");
        }

        // Token variable reference validation (outside token definition files).
        if (!isTokenFile) {
          const { varNames, stripped: strippedVal } = inspectCssVars(value, isValidTokenVarName);
          for (const varName of varNames) {
            if (!isFs && layer !== "F1" && varName.startsWith("--nt-canvas-")) {
              bump("fs-selector-reservation");
            } else if (!isValidTokenVarName(varName)) {
              bump("token-reference");
            }
          }

          if (!prop.startsWith("--")) {
            if (!NON_COLOR_PROPS.has(prop)) {
              bump("raw-color", countRawColorsInValue(value, isValidTokenVarName));
            }
            if (SPACING_PROPS.has(prop) && hasNonZeroPxOrRem(strippedVal)) {
              bump("raw-spacing");
            }
            if (prop === "font-size" && hasNonZeroPxOrRem(strippedVal)) {
              bump("raw-font-size");
            }
            if (RADIUS_PROPS.has(prop) && hasNonZeroPxOrRem(strippedVal)) {
              bump("raw-border-radius");
            }
          }
        }

        if (!inReducedMotion) {
          const motionKind = isActiveMotionDeclaration(prop, value);
          if (motionKind) {
            motionEntries.push({
              selectors: effectiveSelectors,
              kind: motionKind,
              order: currentOrder,
              important: /!important\s*$/i.test(value)
            });
          }
        }
      }

      if (nestedBlocks.length > 0) {
        walkBlocks(nestedBlocks, insideAllowedLayer, inReducedMotion, inConstrainedMedia, effectiveSelectors);
      }
    }
  }

  walkBlocks(parseCssBlocks(stripped), false, false, false, null);

  for (const entry of motionEntries) {
    const allCovered = entry.selectors.every((sel) =>
      reducedMotionOverrides.some((ov) => overrideWinsCascade(entry, sel, ov))
    );
    if (!allCovered) {
      bump("reduced-motion");
    }
  }

  return counts;
}

function sortCssBaseline(baseline) {
  const files = {};
  for (const file of Object.keys(baseline.files).sort()) {
    const row = baseline.files[file];
    const sortedRow = {};
    for (const rule of Object.keys(row).sort()) {
      if (row[rule] > 0) { sortedRow[rule] = row[rule]; }
    }
    if (Object.keys(sortedRow).length > 0) {
      files[file] = sortedRow;
    }
  }
  return { version: 1, files };
}

export function validateCssBaseline(baseline, label = "css-baseline") {
  if (!baseline || typeof baseline !== "object" || Array.isArray(baseline)) {
    throw new Error(`Invalid ${label}: expected object`);
  }
  for (const key of Object.keys(baseline)) {
    if (key !== "version" && key !== "files") {
      throw new Error(`Invalid ${label}: unknown top-level key "${key}"`);
    }
  }
  if (baseline.version !== 1) {
    throw new Error(`Invalid ${label}: expected version 1`);
  }
  if (!baseline.files || typeof baseline.files !== "object" || Array.isArray(baseline.files)) {
    throw new Error(`Invalid ${label}: expected files object`);
  }
  for (const [file, row] of Object.entries(baseline.files)) {
    if (!isNormalizedRelPath(file)) {
      throw new Error(`Invalid ${label}: unnormalized path "${file}"`);
    }
    if (!row || typeof row !== "object" || Array.isArray(row) || Object.keys(row).length === 0) {
      throw new Error(`Invalid ${label}: empty or invalid row for "${file}"`);
    }
    for (const [rule, count] of Object.entries(row)) {
      if (!CSS_RULE_SET.has(rule)) {
        throw new Error(`Invalid ${label}: unknown rule "${rule}" on "${file}"`);
      }
      if (!Number.isSafeInteger(count) || count < 1) {
        throw new Error(`Invalid ${label}: expected positive integer for "${file}" "${rule}", got ${count}`);
      }
    }
  }
}

export function compareCssBaselines(next, prev, { checkStale = false } = {}) {
  validateCssBaseline(next, "current");
  validateCssBaseline(prev, "baseline");
  const errors = [];
  for (const [file, row] of Object.entries(next.files)) {
    const prevRow = prev.files[file] ?? {};
    for (const [rule, count] of Object.entries(row)) {
      const limit = prevRow[rule] ?? 0;
      if (count > limit) {
        errors.push(`${file}: ${rule} (${count} > ${limit})`);
      }
    }
  }
  if (checkStale) {
    for (const [file, prevRow] of Object.entries(prev.files)) {
      const nextRow = next.files[file];
      if (!nextRow) {
        errors.push(`stale CSS baseline entry: ${file}`);
        continue;
      }
      for (const [rule, prevCount] of Object.entries(prevRow)) {
        const nextCount = nextRow[rule] ?? 0;
        if (nextCount < prevCount) {
          errors.push(`stale CSS baseline entry: ${file} ${rule} (${nextCount} < ${prevCount})`);
        }
      }
    }
  }
  return errors;
}

export function lintPackageCss(root = repoRoot) {
  const pkgs = packagesByLayer(root, ["F1", "FS", "F2", "F3"]);
  const files = {};
  const blocksBySignature = new Map();
  let inspectedFiles = 0;
  for (const pkg of pkgs) {
    const srcDir = join(root, pkg.dir, "src");
    if (!existsSync(srcDir)) { continue; }
    const cssFiles = ts.sys.readDirectory(srcDir, [".css"], ["**/node_modules/**"]).sort();
    for (const absPath of cssFiles) {
      const rel = fromRoot(root, absPath);
      const collectBlocks = (pkg.layer === "F2" || pkg.layer === "F3")
        ? ({ selector, signature }) => {
            let list = blocksBySignature.get(signature);
            if (!list) { list = []; blocksBySignature.set(signature, list); }
            list.push({ pkg: pkg.name, file: rel, selector });
          }
        : undefined;
      const counts = lintCssContent(absPath, readFileSync(absPath, "utf8"), {
        layer: pkg.layer,
        packageDir: pkg.dir,
        collectBlocks
      });
      inspectedFiles++;
      if (Object.keys(counts).length > 0) {
        files[rel] = counts;
      }
    }
  }

  const duplicateBlocks = [];
  for (const [signature, occurrences] of blocksBySignature) {
    const distinctPackages = new Set(occurrences.map((o) => o.pkg));
    if (distinctPackages.size >= 2) {
      duplicateBlocks.push({
        signature,
        packages: [...distinctPackages].sort(),
        occurrences
      });
    }
  }
  duplicateBlocks.sort((a, b) => a.signature.localeCompare(b.signature));

  const baseline = sortCssBaseline({ version: 1, files });
  const totals = Object.fromEntries(CSS_RULES.map((rule) => [rule, 0]));
  for (const row of Object.values(baseline.files)) {
    for (const [rule, count] of Object.entries(row)) {
      totals[rule] += count;
    }
  }
  return {
    inspectedFiles,
    baseline,
    duplicateBlocks,
    summary: {
      filesWithFindings: Object.keys(baseline.files).length,
      duplicateBlockCount: duplicateBlocks.length,
      totals
    }
  };
}

export function loadBaseCssBaseline(root, baseRef, relPath = CSS_BASELINE_PATH) {
  let mergeBase;
  try {
    mergeBase = execFileSync("git", ["merge-base", "HEAD", baseRef], {
      cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"]
    }).trim();
  } catch (error) {
    throw new Error(`Failed to resolve merge-base for --base "${baseRef}": ${error.message}`);
  }
  const listed = execFileSync("git", ["ls-tree", "--name-only", mergeBase, "--", relPath], {
    cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"]
  }).trim();
  if (!listed) { return undefined; }
  const raw = execFileSync("git", ["show", `${mergeBase}:${relPath}`], {
    cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"]
  });
  const parsed = JSON.parse(raw);
  validateCssBaseline(parsed, `base(${baseRef})`);
  return parsed;
}

function main() {
  const { values } = parseArgs({
    options: {
      json: { type: "boolean" },
      report: { type: "boolean" },
      "bootstrap-baseline": { type: "boolean" },
      "update-baseline": { type: "boolean" },
      "check-baseline": { type: "boolean" },
      base: { type: "string" },
      baseline: { type: "string" },
      root: { type: "string" }
    }
  });

  const targetRoot = values.root ? resolve(values.root) : repoRoot;
  const baselineFile = values.baseline ?? CSS_BASELINE_PATH;
  const baselineAbs = resolve(targetRoot, baselineFile);

  if (values["bootstrap-baseline"] && values["update-baseline"]) {
    console.error("Cannot combine --bootstrap-baseline and --update-baseline");
    process.exitCode = 1;
    return;
  }

  if (values["bootstrap-baseline"] && existsSync(baselineAbs)) {
    console.error(`Refusing to overwrite existing CSS baseline with --bootstrap-baseline: ${baselineFile} (use --update-baseline)`);
    process.exitCode = 1;
    return;
  }

  const report = lintPackageCss(targetRoot);

  if (values["bootstrap-baseline"] || values["update-baseline"]) {
    try {
      validateCssBaseline(report.baseline, baselineFile);
      if (values.base) {
        const baseBaseline = loadBaseCssBaseline(targetRoot, values.base, baselineFile);
        if (baseBaseline) {
          const inflation = compareCssBaselines(report.baseline, baseBaseline, { checkStale: false });
          if (inflation.length > 0) {
            console.error(inflation.map((msg) => `CSS baseline inflation vs ${values.base}: ${msg}`).join("\n"));
            process.exitCode = 1;
            return;
          }
        }
      }
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
      return;
    }
    writeFileSync(baselineAbs, JSON.stringify(report.baseline, null, 2) + "\n");
    if (values.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(`Wrote ${baselineFile} (${report.summary.filesWithFindings} files)`);
    }
    return;
  }

  // Fail closed when baseline is missing outside explicit --report mode (W0-2)
  // and run validation BEFORE formatting --json output (W0-3).
  const checkMode = Boolean(values["check-baseline"] || values.base || !values.report);
  const errors = [];
  if (checkMode) {
    if (!existsSync(baselineAbs)) {
      errors.push(`Missing CSS baseline file: ${baselineFile}`);
    } else {
      try {
        const checkedIn = JSON.parse(readFileSync(baselineAbs, "utf8"));
        errors.push(...compareCssBaselines(report.baseline, checkedIn, { checkStale: true }));
        if (values.base) {
          const baseBaseline = loadBaseCssBaseline(targetRoot, values.base, baselineFile);
          if (baseBaseline) {
            errors.push(
              ...compareCssBaselines(checkedIn, baseBaseline, { checkStale: false })
                .map((msg) => `CSS baseline inflation vs ${values.base}: ${msg}`)
            );
          }
        }
      } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error));
      }
    }
  }

  if (values.json) {
    const payload = checkMode ? { ...report, errors } : report;
    console.log(JSON.stringify(payload, null, 2));
    if (errors.length > 0) { process.exitCode = 1; }
    return;
  }

  if (checkMode) {
    if (errors.length > 0) {
      console.error(errors.join("\n"));
      process.exitCode = 1;
    } else {
      console.log(`Package CSS lint passed (${report.inspectedFiles} files inspected, ${report.summary.filesWithFindings} baselined)`);
    }
    return;
  }

  console.log(`Package CSS lint inspected ${report.inspectedFiles} files (${report.summary.filesWithFindings} with findings)`);
  for (const rule of CSS_RULES) {
    console.log(`  ${rule}: ${report.summary.totals[rule]}`);
  }
  console.log(`  duplicateBlocks: ${report.summary.duplicateBlockCount}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
