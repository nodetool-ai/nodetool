#!/usr/bin/env node
/**
 * Format-preserving AST codemod for migrating direct `@mui/*` and dead
 * `@emotion/react` JSX pragmas in F2/F3 packages to `@nodetool-ai/ui`
 * (`@nodetool-ai/ui`, `@nodetool-ai/ui/icons`, `@nodetool-ai/ui/tokens`,
 * `@nodetool-ai/ui/legacy`).
 *
 * Usage:
 *   node scripts/migrate-mui-to-ui.mjs --dry-run --report
 *   node scripts/migrate-mui-to-ui.mjs --write --package packages/model3d-editor
 *   node scripts/migrate-mui-to-ui.mjs --write --file packages/sketch-editor/src/components/tools/types.ts
 *   node scripts/migrate-mui-to-ui.mjs --dry-run --only icons,hooks,types,pragmas --json
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, extname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import ts from "typescript";
import {
  applyTextEdits,
  collectModuleDependencies,
  detectEmotionPragmas,
  fromRoot,
  isEmotionModule,
  isMuiCoreModule,
  isMuiIconModule,
  listDirectorySourceFiles,
  listPackageSourceFiles,
  packageName,
  packagesByLayer,
  parseSourceFile,
  parseTsConfig,
  slash
} from "./lib/editor-ast.mjs";
import { matchingExport, workspaces } from "./lib/editor-packages.mjs";

const defaultRepoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const VALID_CATEGORIES = new Set(["icons", "hooks", "types", "pragmas"]);
const VALID_ICON_SIZE_TIERS = new Set(["xs", "sm", "md", "lg"]);
const VALID_BREAKPOINTS = new Set(["sm", "md", "lg"]);

/**
 * Per-binding migration table (docs/plans/headless-ui-architecture.md §2.2).
 * Every target symbol is verified against the target entry's actual exports
 * before emitting any edit.
 */
const CORE_BINDING_RULES = new Map([
  [
    "@mui/material/SvgIcon::SvgIconProps",
    { targetModule: "@nodetool-ai/ui", targetSymbol: "SvgIconProps", category: "types", forceTypeOnly: true }
  ],
  [
    "@mui/material/styles::Theme",
    { targetModule: "@nodetool-ai/ui/legacy", targetSymbol: "Theme", category: "types", forceTypeOnly: true }
  ],
  [
    "@mui/material::Theme",
    { targetModule: "@nodetool-ai/ui/legacy", targetSymbol: "Theme", category: "types", forceTypeOnly: true }
  ],
  [
    "@mui/material/styles::SxProps",
    { targetModule: "@nodetool-ai/ui/legacy", targetSymbol: "SxProps", category: "types", forceTypeOnly: true }
  ],
  [
    "@mui/material::SxProps",
    { targetModule: "@nodetool-ai/ui/legacy", targetSymbol: "SxProps", category: "types", forceTypeOnly: true }
  ],
  [
    "@mui/material/styles::useTheme",
    { targetModule: "@nodetool-ai/ui/legacy", targetSymbol: "useTheme", category: "hooks", forceTypeOnly: false }
  ],
  [
    "@mui/material::useTheme",
    { targetModule: "@nodetool-ai/ui/legacy", targetSymbol: "useTheme", category: "hooks", forceTypeOnly: false }
  ],
  [
    "@mui/material/styles::useColorScheme",
    { targetModule: "@nodetool-ai/ui", targetSymbol: "useColorScheme", category: "hooks", forceTypeOnly: false }
  ],
  [
    "@mui/material/styles::alpha",
    { targetModule: "@nodetool-ai/ui/tokens", targetSymbol: "withAlpha", category: "hooks", forceTypeOnly: false }
  ],
  [
    "@mui/material/styles::ThemeProvider",
    {
      manualOnly: true,
      category: "hooks",
      reason: "Replace <ThemeProvider theme={...}> with <EditorThemeScope> (no theme prop) manually"
    }
  ],
  [
    "@mui/material::ThemeProvider",
    {
      manualOnly: true,
      category: "hooks",
      reason: "Replace <ThemeProvider theme={...}> with <EditorThemeScope> (no theme prop) manually"
    }
  ],
  [
    "@mui/system::SystemCssProperties",
    {
      manualOnly: true,
      category: "types",
      reason: "SystemCssProperties is intentionally not exported from @nodetool-ai/ui; fix call site directly"
    }
  ]
]);

const SUBPATH_FOR_TARGET = new Map([
  ["@nodetool-ai/ui", "."],
  ["@nodetool-ai/ui/legacy", "./legacy"],
  ["@nodetool-ai/ui/icons", "./icons"],
  ["@nodetool-ai/ui/tokens", "./tokens"]
]);

function resolveEntryAbsPath(root, packageDir, manifest, subpath) {
  let entryRel;
  if (manifest.exports && typeof manifest.exports === "object") {
    const key = matchingExport(manifest.exports, subpath);
    const target = key ? manifest.exports[key] : undefined;
    if (typeof target === "string") {
      entryRel = target;
    } else if (target && typeof target === "object") {
      entryRel = target["nodetool-dev"] ?? target.import ?? target.default;
    }
  } else if (typeof manifest.exports === "string" && subpath === ".") {
    entryRel = manifest.exports;
  } else if (subpath === ".") {
    entryRel = manifest.main;
  }
  if (!entryRel || entryRel.includes("*")) { return undefined; }
  const entryAbs = resolve(root, packageDir, entryRel);
  return existsSync(entryAbs) ? entryAbs : undefined;
}

export function resolveUiTargetExports(root) {
  const map = new Map();
  for (const targetModule of SUBPATH_FOR_TARGET.keys()) {
    map.set(targetModule, new Set());
  }
  const pkgJsonPath = join(root, "packages/ui/package.json");
  if (!existsSync(pkgJsonPath)) { return map; }
  const manifest = JSON.parse(readFileSync(pkgJsonPath, "utf8"));

  const resolvedEntries = [];
  for (const [targetModule, subpath] of SUBPATH_FOR_TARGET) {
    const entryAbs = resolveEntryAbsPath(root, "packages/ui", manifest, subpath);
    if (entryAbs) { resolvedEntries.push({ targetModule, entryAbs }); }
  }
  if (resolvedEntries.length === 0) { return map; }

  const parsed = parseTsConfig(join(root, "packages/ui/tsconfig.json"));
  const options = {
    ...(parsed?.options ?? {}),
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    customConditions: ["nodetool-dev", "browser"],
    noEmit: true,
    skipLibCheck: true,
    noLib: true,
    types: []
  };
  const program = ts.createProgram(
    resolvedEntries.map((e) => e.entryAbs),
    options
  );
  const checker = program.getTypeChecker();
  for (const { targetModule, entryAbs } of resolvedEntries) {
    const sf = program.getSourceFile(entryAbs);
    if (!sf) { continue; }
    const sym = checker.getSymbolAtLocation(sf);
    if (!sym) { continue; }
    map.set(targetModule, new Set(checker.getExportsOfModule(sym).map((entry) => entry.getName())));
  }
  return map;
}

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

function detectQuoteAndSemicolon(raw) {
  const quote = raw.includes("'") && !raw.includes('"') ? "'" : '"';
  const semi = raw.trimEnd().endsWith(";") ? ";" : "";
  return { quote, semi };
}

function formatNamedSpecifier(imported, local, isTypeOnly, declTypeOnly) {
  const prefix = isTypeOnly && !declTypeOnly ? "type " : "";
  return imported === local ? `${prefix}${local}` : `${prefix}${imported} as ${local}`;
}

function formatImportDeclaration(moduleSpecifier, bindings, { quote = '"', semi = ";" } = {}) {
  const allTypeOnly = bindings.length > 0 && bindings.every((b) => b.isTypeOnly);
  const parts = bindings.map((b) =>
    formatNamedSpecifier(b.targetSymbol ?? b.imported, b.local, b.isTypeOnly, allTypeOnly)
  );
  const typeKeyword = allTypeOnly ? "type " : "";
  return `import ${typeKeyword}{ ${parts.join(", ")} } from ${quote}${moduleSpecifier}${quote}${semi}`;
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
 * for top-level imported symbols.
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

function isValueReferenceIdentifier(node) {
  const parent = node.parent;
  if (!parent) { return false; }
  if (ts.isImportSpecifier(parent) || ts.isImportClause(parent) || ts.isNamespaceImport(parent)) {
    return false;
  }
  if (ts.isPropertyAccessExpression(parent) && parent.name === node) { return false; }
  if (ts.isPropertyAssignment(parent) && parent.name === node) { return false; }
  if (ts.isBindingElement(parent) && (parent.propertyName === node || parent.name === node)) { return false; }
  if (ts.isParameter(parent) && parent.name === node) { return false; }
  if (ts.isVariableDeclaration(parent) && parent.name === node) { return false; }
  if ((ts.isFunctionDeclaration(parent) || ts.isFunctionExpression(parent) || ts.isClassDeclaration(parent) || ts.isClassExpression(parent)) && parent.name === node) {
    return false;
  }
  if (ts.isTypeReferenceNode(parent) || ts.isTypeQueryNode(parent) || ts.isQualifiedName(parent)) {
    return false;
  }
  if (ts.isJsxAttribute(parent) && parent.name === node) { return false; }
  return true;
}

function extractBreakpointDownArg(callExpr) {
  if (callExpr.arguments.length !== 1) { return undefined; }
  const arg = unwrapExpr(callExpr.arguments[0]);
  if (!arg) { return undefined; }
  let body = arg;
  if (ts.isArrowFunction(arg) && !ts.isBlock(arg.body)) {
    body = unwrapExpr(arg.body);
  }
  if (!body || !ts.isCallExpression(body) || body.arguments.length !== 1) {
    return undefined;
  }
  const callee = unwrapExpr(body.expression);
  if (!callee || !ts.isPropertyAccessExpression(callee) || callee.name.text !== "down") {
    return undefined;
  }
  const bpObj = unwrapExpr(callee.expression);
  if (!bpObj || !ts.isPropertyAccessExpression(bpObj) || bpObj.name.text !== "breakpoints") {
    return undefined;
  }
  const bpArg = unwrapExpr(body.arguments[0]);
  if (!bpArg || !ts.isStringLiteralLike(bpArg) || !VALID_BREAKPOINTS.has(bpArg.text)) {
    return undefined;
  }
  return bpArg.text;
}

function findUseMediaQueryCalls(sf, localName) {
  const calls = [];
  const callCalleeNodes = new Set();
  let allMappable = true;
  let breakpointDownShadowedAtCall = false;

  visitWithLexicalScope(sf, (node, shadowed) => {
    if (ts.isCallExpression(node)) {
      const callee = unwrapExpr(node.expression);
      if (callee && ts.isIdentifier(callee) && callee.text === localName && !shadowed.has(localName)) {
        callCalleeNodes.add(callee);
        const bp = extractBreakpointDownArg(node);
        if (bp) {
          calls.push({ node, breakpoint: bp });
          if (shadowed.has("useBreakpointDown")) {
            breakpointDownShadowedAtCall = true;
          }
        } else {
          allMappable = false;
        }
      }
    }
  });

  // Also ensure no unshadowed non-call reference to the imported `useMediaQuery` exists
  // (e.g. passing `useMediaQuery` as a callback value).
  visitWithLexicalScope(sf, (node, shadowed) => {
    if (
      ts.isIdentifier(node) &&
      node.text === localName &&
      !shadowed.has(localName) &&
      !callCalleeNodes.has(node) &&
      isValueReferenceIdentifier(node)
    ) {
      allMappable = false;
    }
  });

  return {
    calls,
    allMappable: calls.length > 0 && allMappable,
    breakpointDownShadowedAtCall
  };
}

function extractSingleIconSizeTier(sxAttr) {
  if (!sxAttr.initializer || !ts.isJsxExpression(sxAttr.initializer) || !sxAttr.initializer.expression) {
    return undefined;
  }
  const expr = unwrapExpr(sxAttr.initializer.expression);
  if (!expr || !ts.isObjectLiteralExpression(expr) || expr.properties.length !== 1) {
    return undefined;
  }
  const prop = expr.properties[0];
  if (!ts.isPropertyAssignment(prop)) { return undefined; }
  const key = ts.isIdentifier(prop.name) || ts.isStringLiteralLike(prop.name) ? prop.name.text : undefined;
  if (key !== "fontSize") { return undefined; }
  const val = unwrapExpr(prop.initializer);
  if (!val || !ts.isPropertyAccessExpression(val)) { return undefined; }
  const base = unwrapExpr(val.expression);
  if (!base || !ts.isIdentifier(base) || base.text !== "ICON_SIZE") { return undefined; }
  const tier = val.name.text;
  return VALID_ICON_SIZE_TIERS.has(tier) ? tier : undefined;
}

function objectLiteralProvablyCssFree(objExpr) {
  for (const prop of objExpr.properties) {
    if (ts.isSpreadAssignment(prop)) { return false; }
    if (ts.isPropertyAssignment(prop)) {
      if (ts.isComputedPropertyName(prop.name)) { return false; }
      const key = ts.isIdentifier(prop.name) || ts.isStringLiteralLike(prop.name) ? prop.name.text : undefined;
      if (!key || key === "css") { return false; }
    } else if (ts.isShorthandPropertyAssignment(prop)) {
      if (prop.name.text === "css") { return false; }
    } else {
      return false;
    }
  }
  return true;
}

/**
 * Inspect direct `css={...}` JSX attributes AND JSX spread attributes (W0-12).
 * Structural TypeScript types cannot rule out excess runtime `css` properties
 * on narrowed values (e.g. `const p: { id: string } = obj; <div {...p} />`),
 * so only closed object literal spreads provably free of `css` allow removing
 * `@jsxImportSource @emotion/react`.
 * Returns `{ hasCss: boolean, kind?: "direct" | "spread-css" | "spread-unresolved" }`.
 */
function inspectJsxCssUsage(sf) {
  let result = { hasCss: false };
  function visit(node) {
    if (result.hasCss) { return; }
    if (ts.isJsxAttribute(node) && node.name.getText(sf) === "css") {
      result = { hasCss: true, kind: "direct" };
      return;
    }
    if (ts.isJsxSpreadAttribute(node)) {
      const expr = unwrapExpr(node.expression);
      if (expr && ts.isObjectLiteralExpression(expr)) {
        if (!objectLiteralProvablyCssFree(expr)) {
          result = { hasCss: true, kind: "spread-css" };
          return;
        }
      } else {
        result = { hasCss: true, kind: "spread-unresolved" };
        return;
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(sf);
  return result;
}

function resolveIconExportName(glyphName, iconExports) {
  const candidates = glyphName.endsWith("Icon")
    ? [glyphName, glyphName.slice(0, -4)]
    : [`${glyphName}Icon`, glyphName];
  for (const candidate of candidates) {
    if (iconExports.has(candidate)) {
      return { verified: true, targetSymbol: candidate };
    }
  }
  return { verified: false, targetSymbol: candidates[0] };
}

function lineRemovalRange(text, start, end) {
  let lineStart = start;
  while (lineStart > 0 && (text[lineStart - 1] === " " || text[lineStart - 1] === "\t")) {
    lineStart--;
  }
  let lineEnd = end;
  if (text[lineEnd] === "\r" && text[lineEnd + 1] === "\n") {
    lineEnd += 2;
  } else if (text[lineEnd] === "\n") {
    lineEnd += 1;
  }
  if (lineStart === 0 || text[lineStart - 1] === "\n") {
    return { start: lineStart, end: lineEnd };
  }
  return { start, end };
}

function pragmaEditForComment(text, range) {
  const raw = text.slice(range.start, range.end);
  const stripped = raw
    .replace(/^\/\*\*?\s*@jsxImportSource\s+@emotion\/react\s*\*\/$/, "")
    .replace(/^\/\/\s*@jsxImportSource\s+@emotion\/react\s*$/, "");
  if (stripped === "") {
    return { ...lineRemovalRange(text, range.start, range.end), replacement: "" };
  }
  // Multi-line comment containing other docs alongside the pragma: strip only the pragma line.
  const withoutPragmaLine = raw.replace(/^[ \t]*\*?[ \t]*@jsxImportSource\s+@emotion\/react[^\r\n]*(?:\r?\n)?/m, "");
  if (withoutPragmaLine !== raw) {
    return { start: range.start, end: range.end, replacement: withoutPragmaLine };
  }
  return undefined;
}

function findExistingModuleImports(sf) {
  const existing = new Map();
  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt) && ts.isStringLiteralLike(stmt.moduleSpecifier)) {
      const mod = stmt.moduleSpecifier.text;
      if (!existing.has(mod)) { existing.set(mod, []); }
      existing.get(mod).push(stmt);
    }
  }
  return existing;
}

function collectDeclaredLocals(sf) {
  const locals = new Set();
  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt) && stmt.importClause) {
      if (stmt.importClause.name) { locals.add(stmt.importClause.name.text); }
      const nb = stmt.importClause.namedBindings;
      if (nb && ts.isNamespaceImport(nb)) { locals.add(nb.name.text); }
      if (nb && ts.isNamedImports(nb)) {
        for (const el of nb.elements) { locals.add(el.name.text); }
      }
    } else if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        collectBindingNames(decl.name, locals);
      }
    } else if ((ts.isFunctionDeclaration(stmt) || ts.isClassDeclaration(stmt)) && stmt.name) {
      locals.add(stmt.name.text);
    }
  }
  return locals;
}

/**
 * Transform a single TypeScript/TSX source string without touching disk.
 */
export function transformMuiSource(filePath, text, {
  targetExports,
  categories = VALID_CATEGORIES
} = {}) {
  const sf = parseSourceFile(filePath, text);
  const deps = collectModuleDependencies(sf, { includeMocks: false });
  const pragmas = detectEmotionPragmas(sf, text);
  const existingByModule = findExistingModuleImports(sf);
  const existingLocals = collectDeclaredLocals(sf);

  const edits = [];
  const applied = [];
  const blockedBindings = [];
  const manualReview = [];
  const iconRewrites = [];
  const rewrittenIconLocals = new Set();

  const iconExports = targetExports.get("@nodetool-ai/ui/icons") ?? new Set();
  const uiExports = targetExports.get("@nodetool-ai/ui") ?? new Set();

  // Track icon declarations so multiple `@mui/icons-material/*` imports collapse cleanly.
  const iconDeclBatch = [];

  for (const dep of deps) {
    if (dep.kind !== "import") { continue; }
    const stmt = dep.node;
    const spec = dep.specifier;
    const rawStmt = text.slice(stmt.getStart(sf), stmt.getEnd());
    const style = detectQuoteAndSemicolon(rawStmt);

    if (isMuiIconModule(spec)) {
      if (!categories.has("icons")) { continue; }
      if (spec.startsWith("@mui/icons-material/")) {
        const glyphName = spec.slice("@mui/icons-material/".length);
        const defaultBinding = dep.bindings.find((b) => b.kind === "default");
        if (!defaultBinding) {
          manualReview.push({ file: filePath, specifier: spec, reason: "Non-default import from icon subpath" });
          continue;
        }
        const resolved = resolveIconExportName(glyphName, iconExports);
        if (!resolved.verified) {
          blockedBindings.push({
            file: filePath,
            sourceModule: spec,
            imported: glyphName,
            local: defaultBinding.local,
            targetModule: "@nodetool-ai/ui/icons",
            targetSymbol: resolved.targetSymbol,
            reason: "missing-target-export"
          });
          continue;
        }
        iconDeclBatch.push({
          stmt,
          style,
          bindings: [{
            imported: glyphName,
            targetSymbol: resolved.targetSymbol,
            local: defaultBinding.local,
            isTypeOnly: defaultBinding.isTypeOnly
          }]
        });
        if (!defaultBinding.isTypeOnly) {
          rewrittenIconLocals.add(defaultBinding.local);
        }
        applied.push({
          kind: "icon-import",
          from: spec,
          to: "@nodetool-ai/ui/icons",
          symbol: resolved.targetSymbol,
          local: defaultBinding.local
        });
        continue;
      }

      if (spec === "@mui/icons-material") {
        const rewritten = [];
        const kept = [];
        for (const b of dep.bindings) {
          if (b.kind !== "named") {
            kept.push(b);
            manualReview.push({ file: filePath, specifier: spec, imported: b.imported, reason: "Unsupported icon barrel binding kind" });
            continue;
          }
          if (b.imported === "SvgIconComponent") {
            if (!iconExports.has("IconComponent")) {
              blockedBindings.push({
                file: filePath,
                sourceModule: spec,
                imported: b.imported,
                local: b.local,
                targetModule: "@nodetool-ai/ui/icons",
                targetSymbol: "IconComponent",
                reason: "missing-target-export"
              });
              kept.push(b);
              continue;
            }
            rewritten.push({
              imported: b.imported,
              targetSymbol: "IconComponent",
              local: b.local,
              isTypeOnly: true
            });
            applied.push({
              kind: "icon-type",
              from: spec,
              to: "@nodetool-ai/ui/icons",
              symbol: "IconComponent",
              local: b.local
            });
          } else {
            const resolved = resolveIconExportName(b.imported, iconExports);
            if (!resolved.verified) {
              blockedBindings.push({
                file: filePath,
                sourceModule: spec,
                imported: b.imported,
                local: b.local,
                targetModule: "@nodetool-ai/ui/icons",
                targetSymbol: resolved.targetSymbol,
                reason: "missing-target-export"
              });
              kept.push(b);
              continue;
            }
            rewritten.push({
              imported: b.imported,
              targetSymbol: resolved.targetSymbol,
              local: b.local,
              isTypeOnly: b.isTypeOnly
            });
            if (!b.isTypeOnly) { rewrittenIconLocals.add(b.local); }
            applied.push({
              kind: "icon-import",
              from: spec,
              to: "@nodetool-ai/ui/icons",
              symbol: resolved.targetSymbol,
              local: b.local
            });
          }
        }
        if (rewritten.length > 0) {
          if (kept.length === 0) {
            iconDeclBatch.push({ stmt, style, bindings: rewritten });
          } else {
            const lines = [
              formatImportDeclaration("@nodetool-ai/ui/icons", rewritten, style),
              formatImportDeclaration(spec, kept, style)
            ];
            edits.push({ start: stmt.getStart(sf), end: stmt.getEnd(), replacement: lines.join("\n") });
          }
        }
        continue;
      }
    }

    if (!isMuiCoreModule(spec)) { continue; }

    // Per-binding classification and splitting (ASTRA-ARCH-3)
    const grouped = new Map();
    const kept = [];
    const callEditsForStmt = [];

    for (const b of dep.bindings) {
      if (b.kind !== "named") {
        kept.push(b);
        manualReview.push({
          file: filePath,
          specifier: spec,
          imported: b.imported,
          reason: `Non-named binding (${b.kind}) from ${spec} requires manual migration`
        });
        continue;
      }

      if (spec === "@mui/material" && b.imported === "useMediaQuery") {
        if (!categories.has("hooks")) {
          kept.push(b);
          continue;
        }
        const { calls, allMappable, breakpointDownShadowedAtCall } = findUseMediaQueryCalls(sf, b.local);
        if (!allMappable) {
          kept.push(b);
          manualReview.push({
            file: filePath,
            specifier: spec,
            imported: b.imported,
            reason: "useMediaQuery call does not strictly match breakpoints.down('sm'|'md'|'lg')"
          });
          continue;
        }
        if (!uiExports.has("useBreakpointDown")) {
          kept.push(b);
          blockedBindings.push({
            file: filePath,
            sourceModule: spec,
            imported: b.imported,
            local: b.local,
            targetModule: "@nodetool-ai/ui",
            targetSymbol: "useBreakpointDown",
            reason: "missing-target-export"
          });
          continue;
        }
        const localHook =
          (existingLocals.has("useBreakpointDown") || breakpointDownShadowedAtCall) &&
          b.local !== "useBreakpointDown"
            ? b.local
            : "useBreakpointDown";
        if (!grouped.has("@nodetool-ai/ui")) { grouped.set("@nodetool-ai/ui", []); }
        grouped.get("@nodetool-ai/ui").push({
          imported: b.imported,
          targetSymbol: "useBreakpointDown",
          local: localHook,
          isTypeOnly: false
        });
        for (const call of calls) {
          callEditsForStmt.push({
            start: call.node.getStart(sf),
            end: call.node.getEnd(),
            replacement: `${localHook}(${style.quote}${call.breakpoint}${style.quote})`
          });
        }
        applied.push({
          kind: "hook-rewrite",
          from: spec,
          to: "@nodetool-ai/ui",
          symbol: "useBreakpointDown",
          local: localHook,
          callCount: calls.length
        });
        continue;
      }

      const rule = CORE_BINDING_RULES.get(`${spec}::${b.imported}`);
      if (!rule) {
        kept.push(b);
        manualReview.push({
          file: filePath,
          specifier: spec,
          imported: b.imported,
          reason: `No mechanical mapping for ${b.imported} from ${spec}`
        });
        continue;
      }

      if (!categories.has(rule.category)) {
        kept.push(b);
        continue;
      }

      if (rule.manualOnly) {
        kept.push(b);
        manualReview.push({
          file: filePath,
          specifier: spec,
          imported: b.imported,
          reason: rule.reason
        });
        continue;
      }

      const available = targetExports.get(rule.targetModule) ?? new Set();
      if (!available.has(rule.targetSymbol)) {
        kept.push(b);
        blockedBindings.push({
          file: filePath,
          sourceModule: spec,
          imported: b.imported,
          local: b.local,
          targetModule: rule.targetModule,
          targetSymbol: rule.targetSymbol,
          reason: "missing-target-export"
        });
        continue;
      }

      if (!grouped.has(rule.targetModule)) { grouped.set(rule.targetModule, []); }
      grouped.get(rule.targetModule).push({
        imported: b.imported,
        targetSymbol: rule.targetSymbol,
        local: b.local,
        isTypeOnly: b.isTypeOnly || rule.forceTypeOnly
      });
      applied.push({
        kind: rule.forceTypeOnly || b.isTypeOnly ? "type-import" : "value-import",
        from: spec,
        to: rule.targetModule,
        symbol: rule.targetSymbol,
        local: b.local
      });
    }

    if (grouped.size > 0) {
      const lines = [];
      for (const [targetMod, bindings] of grouped) {
        lines.push(formatImportDeclaration(targetMod, bindings, style));
      }
      if (kept.length > 0) {
        lines.push(formatImportDeclaration(spec, kept, style));
      }
      edits.push({
        start: stmt.getStart(sf),
        end: stmt.getEnd(),
        replacement: lines.join("\n")
      });
      for (const ce of callEditsForStmt) {
        edits.push(ce);
      }
    }
  }

  // Emit collapsed `@nodetool-ai/ui/icons` import for all rewritten icon declarations
  if (iconDeclBatch.length > 0) {
    const combinedBindings = [];
    const seenKeys = new Set();
    for (const entry of iconDeclBatch) {
      for (const b of entry.bindings) {
        const key = `${b.targetSymbol}::${b.local}::${b.isTypeOnly}`;
        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          combinedBindings.push(b);
        }
      }
    }
    const existingIconsStmt = existingByModule.get("@nodetool-ai/ui/icons")?.[0];
    if (existingIconsStmt && existingIconsStmt.importClause?.namedBindings &&
        ts.isNamedImports(existingIconsStmt.importClause.namedBindings)) {
      const existingBindings = [];
      const existingClauseTypeOnly = Boolean(existingIconsStmt.importClause.isTypeOnly);
      for (const el of existingIconsStmt.importClause.namedBindings.elements) {
        const imported = (el.propertyName ?? el.name).text;
        const local = el.name.text;
        const isTypeOnly = existingClauseTypeOnly || Boolean(el.isTypeOnly);
        const key = `${imported}::${local}::${isTypeOnly}`;
        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          existingBindings.push({ imported, targetSymbol: imported, local, isTypeOnly });
        }
      }
      const existingRaw = text.slice(existingIconsStmt.getStart(sf), existingIconsStmt.getEnd());
      const style = detectQuoteAndSemicolon(existingRaw);
      edits.push({
        start: existingIconsStmt.getStart(sf),
        end: existingIconsStmt.getEnd(),
        replacement: formatImportDeclaration(
          "@nodetool-ai/ui/icons",
          [...existingBindings, ...combinedBindings],
          style
        )
      });
      for (const entry of iconDeclBatch) {
        const span = lineRemovalRange(text, entry.stmt.getStart(sf), entry.stmt.getEnd());
        edits.push({ ...span, replacement: "" });
      }
    } else {
      const first = iconDeclBatch[0];
      edits.push({
        start: first.stmt.getStart(sf),
        end: first.stmt.getEnd(),
        replacement: formatImportDeclaration("@nodetool-ai/ui/icons", combinedBindings, first.style)
      });
      for (let i = 1; i < iconDeclBatch.length; i++) {
        const entry = iconDeclBatch[i];
        const span = lineRemovalRange(text, entry.stmt.getStart(sf), entry.stmt.getEnd());
        edits.push({ ...span, replacement: "" });
      }
    }
  }

  // Rewrite `<RewrittenIcon sx={{ fontSize: ICON_SIZE.x }} />` -> `<RewrittenIcon size="x" />`
  // honoring lexical scope so shadowed identifiers are never rewritten (W0-14).
  if (rewrittenIconLocals.size > 0 && categories.has("icons")) {
    visitWithLexicalScope(sf, (node, shadowed) => {
      if (!(ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node))) { return; }
      if (!ts.isIdentifier(node.tagName)) { return; }
      const tagName = node.tagName.text;
      if (!rewrittenIconLocals.has(tagName) || shadowed.has(tagName)) { return; }

      let sxAttr;
      let hasSizeAttr = false;
      for (const attr of node.attributes.properties) {
        if (!ts.isJsxAttribute(attr)) { continue; }
        const attrName = attr.name.getText(sf);
        if (attrName === "sx") { sxAttr = attr; }
        if (attrName === "size") { hasSizeAttr = true; }
      }
      if (sxAttr && !hasSizeAttr) {
        const tier = !shadowed.has("ICON_SIZE") ? extractSingleIconSizeTier(sxAttr) : undefined;
        if (tier) {
          edits.push({
            start: sxAttr.getStart(sf),
            end: sxAttr.getEnd(),
            replacement: `size="${tier}"`
          });
          iconRewrites.push({ icon: tagName, size: tier });
          applied.push({ kind: "icon-size-prop", icon: tagName, size: tier });
        } else {
          manualReview.push({
            file: filePath,
            specifier: "@nodetool-ai/ui/icons",
            imported: tagName,
            reason: "Icon sx prop contains more than fontSize: ICON_SIZE.<tier>; convert manually"
          });
        }
      }
    });
  }

  // Dead `@jsxImportSource @emotion/react` pragma removal (W0-12: checks spreads too)
  if (pragmas.length > 0 && categories.has("pragmas")) {
    const hasEmotionImport = deps.some((d) => isEmotionModule(d.specifier));
    const cssUsage = hasEmotionImport
      ? { hasCss: false }
      : inspectJsxCssUsage(sf);
    if (!hasEmotionImport && !cssUsage.hasCss) {
      for (const range of pragmas) {
        const edit = pragmaEditForComment(text, range);
        if (edit) {
          edits.push(edit);
          applied.push({ kind: "dead-pragma-removed", raw: range.raw });
        }
      }
    } else {
      manualReview.push({
        file: filePath,
        specifier: "@emotion/react",
        imported: "@jsxImportSource",
        reason: hasEmotionImport
          ? "Active @jsxImportSource pragma retained because file imports @emotion/*"
          : cssUsage.kind === "direct"
            ? "Active @jsxImportSource pragma retained because file contains css={...} JSX attributes"
            : "Active @jsxImportSource pragma retained because file contains JSX spread attributes that may carry css"
      });
    }
  }

  const nextText = applyTextEdits(text, edits);
  const changed = nextText !== text;

  // Syntax verification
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
    edits,
    editsCount: edits.length,
    applied,
    blockedBindings,
    manualReview,
    iconRewrites,
    syntaxErrors
  };
}

function verifyIdempotency(filePath, nextText, options) {
  const second = transformMuiSource(filePath, nextText, options);
  return {
    idempotent: !second.changed && second.editsCount === 0,
    secondEditsCount: second.editsCount
  };
}

function tsExtensionForFile(filePath) {
  switch (extname(filePath).toLowerCase()) {
    case ".tsx": return ts.Extension.Tsx;
    case ".ts": return ts.Extension.Ts;
    case ".mts": return ts.Extension.Mts;
    case ".cts": return ts.Extension.Cts;
    case ".jsx": return ts.Extension.Jsx;
    case ".mjs": return ts.Extension.Mjs;
    case ".cjs": return ts.Extension.Cjs;
    default: return ts.Extension.Js;
  }
}

function resolveWorkspaceModuleFile(root, wsMap, specifier, fileExists) {
  const pkg = packageName(specifier);
  const ws = wsMap.get(pkg);
  if (!ws) { return undefined; }
  const subpath = specifier === pkg ? "." : `./${specifier.slice(pkg.length + 1)}`;
  const entryAbs = resolveEntryAbsPath(root, ws.dir, ws.manifest, subpath);
  if (entryAbs && fileExists(entryAbs)) {
    return entryAbs;
  }
  return undefined;
}

const immutableLibSourceCache = new Map();

function getCachedBaseSourceFile(baseHost, fileName, langVersion, onError) {
  const abs = resolve(fileName);
  const normalized = slash(abs);
  if (normalized.includes("/node_modules/") && /\/lib\/lib\.[^/]+\.d\.ts$/.test(normalized)) {
    const key = `${abs}::${langVersion}`;
    let cached = immutableLibSourceCache.get(key);
    if (!cached) {
      cached = baseHost.getSourceFile(fileName, langVersion, onError);
      if (cached) { immutableLibSourceCache.set(key, cached); }
    }
    return cached;
  }
  return baseHost.getSourceFile(fileName, langVersion, onError);
}

function createWorkspaceCompilerHost(root, options, wsMap, overrides = new Map()) {
  const baseHost = ts.createCompilerHost(options);
  const resCache = ts.createModuleResolutionCache(root, (p) => p, options);
  const fileExists = (f) => overrides.has(resolve(f)) || baseHost.fileExists(f);
  const readFile = (f) => overrides.get(resolve(f)) ?? baseHost.readFile(f);
  const host = {
    ...baseHost,
    fileExists,
    readFile,
    getSourceFile: (f, langVersion, onError) => {
      const abs = resolve(f);
      if (overrides.has(abs)) {
        return ts.createSourceFile(f, overrides.get(abs), langVersion, true);
      }
      return getCachedBaseSourceFile(baseHost, f, langVersion, onError);
    },
    resolveModuleNames: (moduleNames, containingFile) =>
      moduleNames.map((name) => {
        const wsTarget = resolveWorkspaceModuleFile(root, wsMap, name, fileExists);
        if (wsTarget) {
          return {
            resolvedFileName: wsTarget,
            extension: tsExtensionForFile(wsTarget),
            isExternalLibraryImport: false
          };
        }
        return ts.resolveModuleName(name, containingFile, options, host, resCache).resolvedModule;
      })
  };
  return host;
}

function buildEditSpanMapper(edits = []) {
  const sorted = [...edits].sort((a, b) => a.start - b.start || a.end - b.end);
  const intervals = [];
  let delta = 0;
  for (let i = 0; i < sorted.length; i++) {
    const e = sorted[i];
    const afterStart = e.start + delta;
    const afterEnd = afterStart + e.replacement.length;
    intervals.push({
      index: i,
      origStart: e.start,
      origEnd: e.end,
      afterStart,
      afterEnd,
      deltaBefore: delta,
      deltaAfter: delta + (e.replacement.length - (e.end - e.start))
    });
    delta += e.replacement.length - (e.end - e.start);
  }

  const overlaps = (aStart, aEnd, bStart, bEnd) => {
    if (aStart === aEnd) { return aStart >= bStart && aStart <= bEnd; }
    if (bStart === bEnd) { return bStart >= aStart && bStart <= aEnd; }
    return aStart < bEnd && aEnd > bStart;
  };

  const beforeKey = (d) => {
    if (typeof d.start !== "number") {
      return `file:${d.code}:${d.message}`;
    }
    const dStart = d.start;
    const dEnd = d.start + (d.length ?? 0);
    let shift = 0;
    for (const iv of intervals) {
      if (overlaps(dStart, dEnd, iv.origStart, iv.origEnd)) {
        return `edit:${iv.index}:${d.code}:${d.message}`;
      }
      if (iv.origEnd <= dStart) {
        shift = iv.deltaAfter;
      } else {
        break;
      }
    }
    return `span:${dStart + shift}:${dEnd + shift}:${d.code}:${d.message}`;
  };

  const afterKey = (d) => {
    if (typeof d.start !== "number") {
      return `file:${d.code}:${d.message}`;
    }
    const dStart = d.start;
    const dEnd = d.start + (d.length ?? 0);
    for (const iv of intervals) {
      if (overlaps(dStart, dEnd, iv.afterStart, iv.afterEnd)) {
        return `edit:${iv.index}:${d.code}:${d.message}`;
      }
    }
    return `span:${dStart}:${dEnd}:${d.code}:${d.message}`;
  };

  return { beforeKey, afterKey };
}

/**
 * In-memory TypeScript semantic validation comparing diagnostics before vs after
 * by multiplicity and mapped source spans (W0-15) under standard React JSX (W0-12).
 */
export function verifyTransformedFilesWithTypeScript(root, packageDir, transformedByAbsPath) {
  const tsconfigPath = join(root, packageDir, "tsconfig.json");
  const parsed = parseTsConfig(tsconfigPath);
  const jsxMode =
    parsed?.options?.jsx === ts.JsxEmit.ReactJSXDev
      ? ts.JsxEmit.ReactJSXDev
      : ts.JsxEmit.ReactJSX;
  // W0-12: Always verify under standard React JSX so removed Emotion pragmas
  // cannot be masked by an inherited `jsxImportSource: "@emotion/react"`.
  const options = {
    ...(parsed?.options ?? {}),
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    customConditions: ["nodetool-dev", "browser"],
    jsx: jsxMode,
    jsxImportSource: "react",
    noEmit: true,
    skipLibCheck: true
  };
  const wsMap = existsSync(join(root, "package.json")) ? workspaces(root) : new Map();
  const rootFiles = [...transformedByAbsPath.keys()];

  const runCheck = (overrides, oldProgram) => {
    const host = createWorkspaceCompilerHost(root, options, wsMap, overrides);
    const program = ts.createProgram(rootFiles, options, host, oldProgram);
    const diagsByFile = new Map();
    for (const file of rootFiles) {
      const sf = program.getSourceFile(file);
      if (!sf) { continue; }
      const diags = [
        ...program.getSyntacticDiagnostics(sf),
        ...program.getSemanticDiagnostics(sf)
      ];
      diagsByFile.set(
        file,
        diags.map((d) => {
          const message = ts.flattenDiagnosticMessageText(d.messageText, "\n");
          const pos = typeof d.start === "number" ? sf.getLineAndCharacterOfPosition(d.start) : undefined;
          return {
            code: d.code,
            message,
            start: d.start,
            length: d.length ?? 0,
            line: pos ? pos.line + 1 : undefined,
            column: pos ? pos.character + 1 : undefined
          };
        })
      );
    }
    return { diagsByFile, program };
  };

  const beforeMap = new Map();
  const afterMap = new Map();
  for (const [abs, pair] of transformedByAbsPath) {
    beforeMap.set(resolve(abs), pair.originalText);
    afterMap.set(resolve(abs), pair.nextText);
  }
  const { diagsByFile: beforeDiags, program: beforeProgram } = runCheck(beforeMap);
  const { diagsByFile: afterDiags } = runCheck(afterMap, beforeProgram);

  // W0-15: Compare diagnostics by multiplicity AND mapped source spans
  const regressions = [];
  for (const file of rootFiles) {
    const pair = transformedByAbsPath.get(file);
    const mapper = buildEditSpanMapper(pair?.edits ?? []);
    const beforeCounts = new Map();
    for (const diag of beforeDiags.get(file) ?? []) {
      const key = mapper.beforeKey(diag);
      beforeCounts.set(key, (beforeCounts.get(key) ?? 0) + 1);
    }
    for (const diag of afterDiags.get(file) ?? []) {
      const key = mapper.afterKey(diag);
      const remaining = beforeCounts.get(key) ?? 0;
      if (remaining > 0) {
        beforeCounts.set(key, remaining - 1);
      } else {
        regressions.push({
          file: fromRoot(root, file),
          code: diag.code,
          message: diag.message,
          ...(diag.line !== undefined ? { line: diag.line, column: diag.column } : {})
        });
      }
    }
  }
  return regressions;
}

function resolveTargetFiles(root, { packageArg, files, includeTests = false }) {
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
      return listPackageSourceFiles(root, match.dir, { includeTests });
    }
    const absDir = isAbsolute(packageArg) ? packageArg : resolve(root, packageArg);
    if (existsSync(absDir)) {
      const relDir = fromRoot(root, absDir);
      const pkgFiles = listPackageSourceFiles(root, relDir, { includeTests });
      if (pkgFiles.length > 0) {
        return pkgFiles;
      }
      return listDirectorySourceFiles(root, relDir, { includeTests });
    }
    throw new Error(`Unknown package or directory: ${packageArg}`);
  }
  const f2f3 = packagesByLayer(root, ["F2", "F3"]);
  return f2f3.flatMap((pkg) => listPackageSourceFiles(root, pkg.dir, { includeTests })).sort();
}

function packageDirForFile(root, absFile) {
  const rel = fromRoot(root, absFile);
  const parts = rel.split("/");
  if (parts[0] === "packages" && parts.length >= 2) {
    return `${parts[0]}/${parts[1]}`;
  }
  if (parts[0] === "web") {
    return "web";
  }
  return ".";
}

export function runMigrateMui({
  root = defaultRepoRoot,
  write = false,
  packageArg,
  files = [],
  only,
  includeTests = false,
  webIcons = false,
  verifyTypes = write
} = {}) {
  // W0-16: Forbid bypassing semantic type verification when writing
  if (write && !verifyTypes) {
    throw new Error("--skip-typecheck (verifyTypes: false) cannot be combined with --write.");
  }

  const effectivePackageArg = webIcons && !packageArg && files.length === 0 ? "web" : packageArg;
  const effectiveOnly = webIcons && !only ? "icons" : only;
  const effectiveIncludeTests = includeTests || webIcons;

  const categories = effectiveOnly
    ? new Set(effectiveOnly.split(",").map((s) => s.trim()).filter(Boolean))
    : new Set(VALID_CATEGORIES);
  for (const cat of categories) {
    if (!VALID_CATEGORIES.has(cat)) {
      throw new Error(`Unknown --only category "${cat}". Valid: ${[...VALID_CATEGORIES].join(", ")}`);
    }
  }

  const targetExports = resolveUiTargetExports(root);
  const targetFiles = resolveTargetFiles(root, {
    packageArg: effectivePackageArg,
    files,
    includeTests: effectiveIncludeTests
  });
  const fileTextCache = new Map();
  for (const absFile of targetFiles) {
    fileTextCache.set(absFile, readFileSync(absFile, "utf8"));
  }

  const results = [];
  const syntaxErrors = [];
  const idempotencyErrors = [];
  const allBlocked = [];
  const allManual = [];
  const byPackageChanged = new Map();

  for (const absFile of targetFiles) {
    const text = fileTextCache.get(absFile);
    const res = transformMuiSource(absFile, text, { targetExports, categories });
    const rel = fromRoot(root, absFile);
    if (res.syntaxErrors.length > 0) {
      syntaxErrors.push({ file: rel, errors: res.syntaxErrors });
    }
    if (res.changed && res.syntaxErrors.length === 0) {
      const idem = verifyIdempotency(absFile, res.nextText, { targetExports, categories });
      if (!idem.idempotent) {
        idempotencyErrors.push({ file: rel, secondEditsCount: idem.secondEditsCount });
      }
    }
    for (const b of res.blockedBindings) {
      allBlocked.push({ ...b, file: rel });
    }
    for (const m of res.manualReview) {
      allManual.push({ ...m, file: rel });
    }
    if (res.changed) {
      const pkgDir = packageDirForFile(root, absFile);
      if (!byPackageChanged.has(pkgDir)) { byPackageChanged.set(pkgDir, new Map()); }
      byPackageChanged.get(pkgDir).set(absFile, res);
    }
    results.push({
      file: rel,
      changed: res.changed,
      editsCount: res.editsCount,
      applied: res.applied,
      blockedCount: res.blockedBindings.length,
      manualCount: res.manualReview.length
    });
  }

  const typeRegressions = [];
  if (verifyTypes && syntaxErrors.length === 0 && idempotencyErrors.length === 0) {
    for (const [pkgDir, fileMap] of byPackageChanged) {
      const regs = verifyTransformedFilesWithTypeScript(root, pkgDir, fileMap);
      typeRegressions.push(...regs);
    }
  }

  const canWrite =
    syntaxErrors.length === 0 &&
    idempotencyErrors.length === 0 &&
    typeRegressions.length === 0 &&
    allBlocked.length === 0;

  let writtenFiles = 0;
  if (write && canWrite) {
    for (const fileMap of byPackageChanged.values()) {
      for (const [absFile, res] of fileMap) {
        writeFileSync(absFile, res.nextText, "utf8");
        writtenFiles++;
      }
    }
  }

  const changedFiles = results.filter((r) => r.changed);
  const summary = {
    mode: write ? "write" : "dry-run",
    scannedFiles: targetFiles.length,
    changedFiles: changedFiles.length,
    writtenFiles,
    appliedEdits: changedFiles.reduce((sum, r) => sum + r.applied.length, 0),
    blockedBindings: allBlocked.length,
    manualReview: allManual.length,
    syntaxErrors: syntaxErrors.length,
    idempotencyErrors: idempotencyErrors.length,
    typeRegressions: typeRegressions.length,
    ready: canWrite,
    failedClosed: !canWrite
  };

  return {
    summary,
    changed: changedFiles,
    blockedBindings: allBlocked,
    manualReview: allManual,
    syntaxErrors,
    idempotencyErrors,
    typeRegressions
  };
}

function formatReportTable(report) {
  const s = report.summary;
  const lines = [
    `migrate-mui-to-ui (${s.mode})`,
    `  scanned files      : ${s.scannedFiles}`,
    `  changed files      : ${s.changedFiles}`,
    `  written files      : ${s.writtenFiles}`,
    `  applied transforms : ${s.appliedEdits}`,
    `  blocked bindings   : ${s.blockedBindings}`,
    `  manual review      : ${s.manualReview}`,
    `  syntax errors      : ${s.syntaxErrors}`,
    `  idempotency errors : ${s.idempotencyErrors}`,
    `  type regressions   : ${s.typeRegressions}`,
    `  ready              : ${s.ready ? "yes" : "no"}`
  ];

  if (report.blockedBindings.length > 0) {
    const byTarget = new Map();
    for (const b of report.blockedBindings) {
      const key = `${b.targetModule}::${b.targetSymbol}`;
      byTarget.set(key, (byTarget.get(key) ?? 0) + 1);
    }
    lines.push("", "Missing target exports (preflight failure):");
    for (const [key, count] of [...byTarget.entries()].sort((a, b) => b[1] - a[1]).slice(0, 20)) {
      lines.push(`  ${String(count).padStart(4)}  ${key}`);
    }
    if (byTarget.size > 20) {
      lines.push(`  ... and ${byTarget.size - 20} more missing symbols`);
    }
  }

  if (report.changed.length > 0) {
    lines.push("", "Ready transforms (sample):");
    for (const item of report.changed.slice(0, 15)) {
      lines.push(`  ${item.file} (${item.applied.length} transforms)`);
    }
    if (report.changed.length > 15) {
      lines.push(`  ... and ${report.changed.length - 15} more files`);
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
      only: { type: "string" },
      "include-tests": { type: "boolean", default: false },
      "web-icons": { type: "boolean", default: false },
      report: { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      strict: { type: "boolean", default: false },
      "skip-typecheck": { type: "boolean", default: false },
      root: { type: "string" }
    }
  });

  const write = Boolean(values.write) && !values["dry-run"];
  // W0-16: Forbid --skip-typecheck combined with --write
  if (write && values["skip-typecheck"]) {
    console.error("Error: --skip-typecheck cannot be combined with --write.");
    process.exitCode = 1;
    return;
  }

  const root = values.root ? resolve(values.root) : defaultRepoRoot;
  const report = runMigrateMui({
    root,
    write,
    packageArg: values.package,
    files: values.file ?? [],
    only: values.only,
    includeTests: Boolean(values["include-tests"]),
    webIcons: Boolean(values["web-icons"]),
    verifyTypes: write
  });

  if (values.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(formatReportTable(report));
  }

  // W0-16: Fail preflight consistently on missing target glyphs/exports in ALL modes
  const hasErrors =
    report.summary.syntaxErrors > 0 ||
    report.summary.idempotencyErrors > 0 ||
    report.summary.typeRegressions > 0 ||
    report.summary.blockedBindings > 0;
  if (hasErrors) {
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  runCli();
}
