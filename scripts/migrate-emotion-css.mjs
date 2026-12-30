#!/usr/bin/env node
/**
 * AST codemod for migrating `@emotion/react` `css({ ... })`,
 * `(theme) => css({ ... })`, and inline `css={css({ ... })}` styles in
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
  buildClassNameMergeEdit,
  buildCssImportEdit,
  buildDeterministicClassName,
  extractObjectToCssTree,
  loadCanonicalNtVars,
  mergeCssFileContent,
  removeUnusedImports,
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

function collectKeyframesVariables(sf, keyframesLocalName) {
  const kfNames = new Set();
  if (!keyframesLocalName) { return kfNames; }
  function visit(node) {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      const init = unwrapExpr(node.initializer);
      if (init && (
        (ts.isTaggedTemplateExpression(init) && ts.isIdentifier(init.tag) && init.tag.text === keyframesLocalName) ||
        (ts.isCallExpression(init) && ts.isIdentifier(init.expression) && init.expression.text === keyframesLocalName)
      )) {
        kfNames.add(node.name.text);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(sf);
  return kfNames;
}

function containsKeyframesReference(node, keyframesVars) {
  if (!keyframesVars || keyframesVars.size === 0) { return false; }
  let found = false;
  function scan(cur) {
    if (found) { return; }
    if (ts.isIdentifier(cur) && keyframesVars.has(cur.text)) {
      const p = cur.parent;
      const isPropName =
        (ts.isPropertyAccessExpression(p) && p.name === cur) ||
        (ts.isPropertyAssignment(p) && p.name === cur);
      if (!isPropName) {
        found = true;
        return;
      }
    }
    ts.forEachChild(cur, scan);
  }
  scan(node);
  return found;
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
  // Walk back to start of line if only horizontal whitespace precedes statement
  let lineStart = start;
  while (lineStart > 0 && (text[lineStart - 1] === " " || text[lineStart - 1] === "\t")) {
    lineStart--;
  }
  if (lineStart === 0 || text[lineStart - 1] === "\n") {
    start = lineStart;
  }
  // Consume trailing newline(s) — at most one blank separator line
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

function analyzeCssDefinition(declName, initExpr, stmt, sf, {
  cssLocalName,
  keyframesVars,
  useThemeLocals,
  validNtVars,
  exportedNames,
  isExported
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
    if (containsKeyframesReference(arg0, keyframesVars)) {
      return { ...baseInfo, status: "skipped", reason: "keyframes-reference" };
    }
    const themeParamNames = new Set(scopeTheme ? [scopeTheme.name] : []);
    const tree = extractObjectToCssTree(arg0, sf, {
      isMuiSx: false,
      allowPartial: false,
      themeParamNames,
      validNtVars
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
      usedTokens: tree.usedTokens
    };
  }

  if (isCssTaggedTemplate(expr, cssLocalName)) {
    if (isExported || exportedNames.has(declName)) {
      return { ...baseInfo, status: "skipped", reason: "exported-style" };
    }
    return { ...baseInfo, status: "skipped", reason: "tagged-template-css" };
  }

  // Case 2: Theme arrow function `const foo = (theme: Theme) => css({ ... })`
  if (ts.isArrowFunction(expr) || ts.isFunctionExpression(expr)) {
    const bodyExpr = unwrapSingleReturnBlock(expr.body);
    const bodyIsCss = bodyExpr && (isCssCall(bodyExpr, cssLocalName) || isCssTaggedTemplate(bodyExpr, cssLocalName));
    if (!bodyIsCss) {
      // Only treat as a style function if it directly returns `css(...)` (not React components
      // that happen to contain a nested `const linkStyles = css(...)` inside their body).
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

    if (expr.parameters.length > 1) {
      return { ...baseInfo, status: "skipped", reason: "multi-arg-style-fn" };
    }
    if (isCssTaggedTemplate(bodyExpr, cssLocalName)) {
      return { ...baseInfo, status: "skipped", reason: "tagged-template-css" };
    }
    if (bodyExpr.arguments.length !== 1) {
      return { ...baseInfo, status: "skipped", reason: "multi-arg-css-call" };
    }
    const arg0 = unwrapExpr(bodyExpr.arguments[0]);
    if (!arg0 || !ts.isObjectLiteralExpression(arg0)) {
      return { ...baseInfo, status: "skipped", reason: "non-object-css-arg" };
    }
    if (containsKeyframesReference(arg0, keyframesVars)) {
      return { ...baseInfo, status: "skipped", reason: "keyframes-reference" };
    }

    const themeParamNames = new Set(scopeTheme ? [scopeTheme.name] : []);
    if (expr.parameters.length === 1) {
      const param = expr.parameters[0];
      if (!ts.isIdentifier(param.name)) {
        return { ...baseInfo, status: "skipped", reason: "destructured-param-style-fn" };
      }
      themeParamNames.add(param.name.text);
    }

    const tree = extractObjectToCssTree(arg0, sf, {
      isMuiSx: false,
      allowPartial: false,
      themeParamNames,
      validNtVars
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
      usedTokens: tree.usedTokens
    };
  }

  return undefined;
}

/**
 * Analyze a local alias wrapping a style function call:
 * - `const buttonCss = useMemo(() => fooStyles(theme), [theme])`
 * - `const viewerStyles = fooStyles(theme)`
 * - `const localCss = useMemo(() => css({ ... }), [theme])`
 */
function analyzeStyleCallAlias(declName, initExpr, stmt, sf, {
  cssLocalName,
  keyframesVars,
  useMemoLocals,
  useThemeLocals,
  validNtVars,
  exportedNames,
  isExported,
  definitionsByName
}) {
  const expr = unwrapExpr(initExpr);
  if (!expr || !ts.isCallExpression(expr)) { return undefined; }

  // Pattern 0: Direct call alias `const viewerStyles = fooStyles(theme)`
  if (ts.isIdentifier(expr.expression) && expr.arguments.length <= 1) {
    const targetDef = definitionsByName.get(expr.expression.text);
    if (targetDef && targetDef.status === "candidate" &&
        (targetDef.kind === "theme-fn" || targetDef.kind === "zero-arg-fn")) {
      const enclosingScope = findEnclosingFunctionOrSource(stmt);
      return {
        name: declName,
        stmt,
        scopeNode: enclosingScope,
        wrapsDefName: targetDef.name,
        callIdentNode: expr.expression,
        isMemoWrapper: true,
        isUseMemo: false
      };
    }
  }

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

  // Pattern A: `useMemo(() => fooStyles(theme), [theme])`
  if (ts.isCallExpression(returned) && ts.isIdentifier(returned.expression) && returned.arguments.length <= 1) {
    const targetDef = definitionsByName.get(returned.expression.text);
    if (targetDef && targetDef.status === "candidate" &&
        (targetDef.kind === "theme-fn" || targetDef.kind === "zero-arg-fn")) {
      const enclosingScope = findEnclosingFunctionOrSource(stmt);
      return {
        name: declName,
        stmt,
        scopeNode: enclosingScope,
        wrapsDefName: targetDef.name,
        callIdentNode: returned.expression,
        isMemoWrapper: true,
        isUseMemo: true
      };
    }
  }

  // Pattern B: `useMemo(() => css({ ... }), [theme])`
  if (isCssCall(returned, cssLocalName)) {
    const res = analyzeCssDefinition(declName, returned, stmt, sf, {
      cssLocalName,
      keyframesVars,
      useThemeLocals,
      validNtVars,
      exportedNames,
      isExported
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

/**
 * Evaluate a JSX `css={expr}` expression into className parts when EVERY
 * referenced style is in `convertibleMap` (or is an inline `css({...})` we can convert).
 */
function resolveJsxCssAttributeExpr(expr, sf, {
  convertibleMap,
  memoAliasMap,
  cssLocalName,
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
      return {
        ok: true,
        parts: [{ kind: "static", value: def.className }],
        usedDefs: [targetName],
        usedMemos: memoAliasMap.has(name) ? [name] : [],
        inlineRules: []
      };
    }
    return { ok: false, reason: "unconvertible-style-ref" };
  }

  // 2. Call expression: `css={panelStyles(theme)}` OR inline `css={css({ ... })}`
  if (ts.isCallExpression(unwrapped)) {
    if (ts.isIdentifier(unwrapped.expression)) {
      const callee = unwrapped.expression.text;
      // Inline `css={css({ ... })}`
      if (callee === cssLocalName && unwrapped.arguments.length === 1) {
        const arg0 = unwrapExpr(unwrapped.arguments[0]);
        if (!arg0 || !ts.isObjectLiteralExpression(arg0)) {
          return { ok: false, reason: "non-object-inline-css" };
        }
        if (containsKeyframesReference(arg0, keyframesVars)) {
          return { ok: false, reason: "keyframes-reference" };
        }
        const themeParamNames = new Set(scopeThemeName ? [scopeThemeName] : []);
        const tree = extractObjectToCssTree(arg0, sf, {
          isMuiSx: false,
          allowPartial: false,
          themeParamNames,
          validNtVars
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
          inlineRules: [{ className, tree, usedTokens: tree.usedTokens }]
        };
      }

      // Style function call `css={fooStyles(theme)}`
      const def = convertibleMap.get(callee);
      if (def && (def.kind === "theme-fn" || def.kind === "zero-arg-fn")) {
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
      }
    }
    return { ok: false, reason: "unconvertible-css-call" };
  }

  // 3. Inline theme callback: `css={(theme) => css({ ... })}`
  if (ts.isArrowFunction(unwrapped) && unwrapped.parameters.length === 1 && ts.isIdentifier(unwrapped.parameters[0].name)) {
    const ret = unwrapSingleReturnBlock(unwrapped.body);
    if (ret && isCssCall(ret, cssLocalName) && ret.arguments.length === 1) {
      const arg0 = unwrapExpr(ret.arguments[0]);
      if (arg0 && ts.isObjectLiteralExpression(arg0) && !containsKeyframesReference(arg0, keyframesVars)) {
        const tree = extractObjectToCssTree(arg0, sf, {
          isMuiSx: false,
          allowPartial: false,
          themeParamNames: new Set([unwrapped.parameters[0].name.text]),
          validNtVars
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
            inlineRules: [{ className, tree, usedTokens: tree.usedTokens }]
          };
        }
        return {
          ok: false,
          reason: tree.skipReasons.has("mui-selector")
            ? "mui-selector"
            : [...tree.skipReasons][0] ?? "dynamic-inline-css"
        };
      }
    }
    return { ok: false, reason: "dynamic-inline-css-callback" };
  }

  // 4. Conditional `css={cond ? styleA : styleB}`
  if (ts.isConditionalExpression(unwrapped)) {
    const left = resolveJsxCssAttributeExpr(unwrapped.whenTrue, sf, {
      convertibleMap, memoAliasMap, cssLocalName, keyframesVars, validNtVars, scopeThemeName, inlineCounterRef, relPath
    });
    const right = resolveJsxCssAttributeExpr(unwrapped.whenFalse, sf, {
      convertibleMap, memoAliasMap, cssLocalName, keyframesVars, validNtVars, scopeThemeName, inlineCounterRef, relPath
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
      convertibleMap, memoAliasMap, cssLocalName, keyframesVars, validNtVars, scopeThemeName, inlineCounterRef, relPath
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
        convertibleMap, memoAliasMap, cssLocalName, keyframesVars, validNtVars, scopeThemeName, inlineCounterRef, relPath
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
  // Verify zero `@emotion/*` imports remain
  for (const dep of collectModuleDependencies(sf, { includeMocks: false })) {
    if (isEmotionModule(dep.specifier)) {
      return { text, stripped: false };
    }
  }
  // Verify zero JSX `css=` attributes remain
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

/**
 * Transform `@emotion/react` `css({ ... })` definitions and inline JSX `css={...}`
 * usages in a single source string into co-located `@layer nt.editors` CSS.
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

  if (!cssLocalName) {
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
  const keyframesVars = collectKeyframesVariables(sf, keyframesLocalName);

  // Step 1: Discover all `const foo = css(...)` / `const foo = (theme) => css(...)` / `function foo(theme) { return css(...); }`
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
            keyframesVars,
            useThemeLocals,
            validNtVars,
            exportedNames,
            isExported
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
        if (isExported || exportedNames.has(node.name.text)) {
          definitions.push({ name: node.name.text, line: line + 1, stmt: node, status: "skipped", reason: "exported-style" });
        } else if (node.parameters.length > 1) {
          definitions.push({ name: node.name.text, line: line + 1, stmt: node, status: "skipped", reason: "multi-arg-style-fn" });
        } else if (isCssTaggedTemplate(bodyExpr, cssLocalName)) {
          definitions.push({ name: node.name.text, line: line + 1, stmt: node, status: "skipped", reason: "tagged-template-css" });
        } else if (bodyExpr.arguments.length === 1 && ts.isObjectLiteralExpression(unwrapExpr(bodyExpr.arguments[0]))) {
          const arg0 = unwrapExpr(bodyExpr.arguments[0]);
          if (containsKeyframesReference(arg0, keyframesVars)) {
            definitions.push({ name: node.name.text, line: line + 1, stmt: node, status: "skipped", reason: "keyframes-reference" });
          } else {
            const themeParamNames = new Set();
            if (node.parameters.length === 1 && ts.isIdentifier(node.parameters[0].name)) {
              themeParamNames.add(node.parameters[0].name.text);
            }
            const tree = extractObjectToCssTree(arg0, sf, {
              isMuiSx: false,
              allowPartial: false,
              themeParamNames,
              validNtVars
            });
            if (tree.dynamicProps.length === 0 && tree.skipReasons.size === 0 &&
                (tree.baseDecls.length > 0 || tree.nestedBlocks.length > 0)) {
              const def = {
                name: node.name.text,
                line: line + 1,
                stmt: node,
                status: "candidate",
                kind: node.parameters.length === 1 ? "theme-fn" : "zero-arg-fn",
                scopeNode: findEnclosingFunctionOrSource(node),
                usesScopeTheme: false,
                tree,
                usedTokens: tree.usedTokens
              };
              definitions.push(def);
              definitionsByName.set(def.name, def);
            } else {
              const reason = tree.skipReasons.has("mui-selector")
                ? "mui-selector"
                : [...tree.skipReasons][0] ?? "empty-or-dynamic-style";
              definitions.push({ name: node.name.text, line: line + 1, stmt: node, status: "skipped", reason });
            }
          }
        }
      }
    }
    ts.forEachChild(node, scanDefinitions);
  }
  scanDefinitions(sf);

  // Step 1b: Discover `useMemo` wrappers around candidate style functions or `css({...})`
  const memoWrappers = new Map(); // memoVarName -> { name, stmt, scopeNode, wrapsDefName, callIdentNode }
  function scanMemos(node) {
    if (ts.isVariableStatement(node) && node.declarationList.declarations.length === 1) {
      const decl = node.declarationList.declarations[0];
      if (ts.isIdentifier(decl.name) && decl.initializer && !definitionsByName.has(decl.name.text)) {
        const res = analyzeStyleCallAlias(decl.name.text, decl.initializer, node, sf, {
          cssLocalName,
          keyframesVars,
          useMemoLocals,
          useThemeLocals,
          validNtVars,
          exportedNames,
          isExported: hasExportModifier(node),
          definitionsByName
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
      candidateDefs.set(def.name, def);
    } else if (def.status === "skipped") {
      skipped.push({ file: relPath, line: def.line, name: def.name, reason: def.reason });
    }
  }

  // Step 2: Inspect all JSX `css={...}` attributes and verify reference safety
  const jsxCssAttrs = [];
  function scanJsxCss(node) {
    if (ts.isJsxAttribute(node) && node.name.getText(sf) === "css") {
      jsxCssAttrs.push(node);
    }
    ts.forEachChild(node, scanJsxCss);
  }
  scanJsxCss(sf);

  // Fixed-point pruning: a candidate definition can only be converted if EVERY
  // reference to it (and to any memo wrapper pointing at it) is inside a
  // convertible JSX `css={...}` attribute whose JSX element can safely receive `className`.
  const activeDefs = new Map(candidateDefs);
  const activeMemos = new Map(memoWrappers);

  let changedPrune = true;
  while (changedPrune) {
    changedPrune = false;
    const memoAliasMap = new Map([...activeMemos.values()].map((m) => [m.name, m.wrapsDefName]));

    // Collect nodes covered by valid JSX `css={...}` attributes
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
        cssLocalName,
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

    // Check memo wrappers first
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

    // Mark callIdentNodes inside surviving memo wrappers as covered
    for (const memo of activeMemos.values()) {
      coveredNodes.add(memo.callIdentNode);
    }

    // Check each active candidate definition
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

  // Step 3: Build edits for surviving JSX `css={...}` attributes, deleted definitions, and CSS rules
  const edits = [];
  const emittedRules = [];
  const convertedDefinitions = [];
  const convertedInline = [];
  const touchedTokens = new Set();
  const memoAliasMap = new Map([...activeMemos.values()].map((m) => [m.name, m.wrapsDefName]));
  const inlineCounterRef = { count: 0 };
  let rewrittenCssAttrs = 0;
  let removedAnyUseMemo = false;

  // Add rules for converted definitions
  for (const def of activeDefs.values()) {
    emittedRules.push({ className: def.className, tree: def.tree });
    convertedDefinitions.push({
      file: relPath,
      line: def.line,
      name: def.name,
      kind: def.kind,
      className: def.className
    });
    for (const t of def.usedTokens) { touchedTokens.add(t); }
    if (def.isUseMemoDirect) { removedAnyUseMemo = true; }
    const span = removeStatementSpan(def.stmt, text, sf);
    edits.push({ start: span.start, end: span.end, replacement: "" });
  }

  // Delete surviving memo / local call wrappers
  for (const memo of activeMemos.values()) {
    if (memo.isUseMemo) { removedAnyUseMemo = true; }
    const span = removeStatementSpan(memo.stmt, text, sf);
    edits.push({ start: span.start, end: span.end, replacement: "" });
  }

  // Rewrite JSX `css={...}` attributes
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
      cssLocalName,
      keyframesVars,
      validNtVars,
      scopeThemeName: scopeTheme?.name,
      inlineCounterRef,
      relPath
    });

    if (!res.ok) {
      // Only record inline `css={css(...)}` skips here (named defs already recorded above)
      const exprUnwrapped = unwrapExpr(attr.initializer.expression);
      if (exprUnwrapped && (isCssCall(exprUnwrapped, cssLocalName) || ts.isArrowFunction(exprUnwrapped))) {
        skipped.push({ file: relPath, line: line + 1, name: "inline-css", reason: res.reason });
      }
      continue;
    }

    const mergeEdit = buildClassNameMergeEdit(el, classAttr, res.parts, sf);
    if (!mergeEdit) { continue; }

    for (const inlineRule of res.inlineRules) {
      emittedRules.push({ className: inlineRule.className, tree: inlineRule.tree });
      convertedInline.push({ file: relPath, line: line + 1, className: inlineRule.className });
      for (const t of inlineRule.usedTokens) { touchedTokens.add(t); }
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

  // If nothing was converted, return unchanged
  if (emittedRules.length === 0 || edits.length === 0) {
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

  const cssBasename = `${basename(filePath).replace(/\.[^.]+$/, "")}.css`;
  const cssFilePath = join(dirname(filePath), cssBasename);
  const merged = mergeCssFileContent(existingCss, emittedRules, { layer: "nt.editors" });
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

  // 2. Remove unused `css`, `useTheme`, `Theme`, `useMemo` (if we deleted one), and touched design tokens
  {
    const sfB = parseSourceFile(filePath, nextText);
    const candidates = new Set([cssLocalName, ...useThemeLocals, ...themeLocals]);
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
