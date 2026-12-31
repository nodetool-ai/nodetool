#!/usr/bin/env node
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import ts from "typescript";
import {
  BROWSER_LAYERS, EDITOR_SHARED_PEERS, NODE_ENTRIES, SHARED_PEERS, UI_FONTS, WEB_BASELINE, WEB_EDITORS,
  checkF3ExportParity, isBannedBrowserUiLibrary, isReservedF1Library, matchingExport, runtimeDependencies, webAliasPattern, workspaces
} from "./lib/editor-packages.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const slash = (path) => path.replaceAll("\\", "/");
const fromRoot = (root, path) => slash(relative(root, path));
const editorDirs = Object.entries(WEB_EDITORS).flatMap(([name, dirs]) =>
  dirs.map((dir) => ["web/src/" + dir + "/", name])
);
const ownerOf = (file) => editorDirs.find(([dir]) => file.startsWith(dir))?.[1];
const sourceExtensions = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];
const testPatterns = ["**/__tests__/**/*", "**/__mocks__/**/*", "**/*.test.*", "**/*.spec.*", "**/*.stories.*"];
const EXCLUDED_SOURCE_PATTERN = /(?:^|\/)(?:__tests__|__mocks__)\/|\.(?:test|spec|stories)\.[^/]+$/;
const NETWORK_APIS = new Set(["fetch", "WebSocket"]);
const GLOBAL_OBJECTS = new Set(["globalThis", "window", "self"]);
const editorFolders = [...new Set(editorDirs.filter(([, name]) => name !== "workflow")
  .map(([dir]) => "/" + dir.split("/").at(-2)))];

function unwrapExpression(node) {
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

function staticLiteralString(node) {
  const expr = unwrapExpression(node);
  if (!expr) { return undefined; }
  if (ts.isStringLiteralLike(expr)) { return expr.text; }
  if (ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = staticLiteralString(expr.left);
    const right = staticLiteralString(expr.right);
    return left !== undefined && right !== undefined ? left + right : undefined;
  }
  return undefined;
}

function astHasNetworkCandidate(root) {
  let found = false;
  function scan(node) {
    if (found) { return; }
    if ((ts.isIdentifier(node) || ts.isStringLiteralLike(node)) && NETWORK_APIS.has(node.text)) {
      found = true;
      return;
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const value = staticLiteralString(node);
      if (value && NETWORK_APIS.has(value)) {
        found = true;
        return;
      }
    }
    ts.forEachChild(node, scan);
  }
  scan(root);
  return found;
}

function propertyNameText(name, resolveString) {
  if (!name) { return undefined; }
  if (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) { return name.text; }
  if (ts.isComputedPropertyName(name)) { return resolveString(name.expression); }
  return undefined;
}

function sourceFiles(root, dir) {
  return ts.sys.readDirectory(
    join(root, dir, "src"), sourceExtensions,
    [...testPatterns, "**/node_modules/**"]
  ).sort();
}

function resolver(root, dir) {
  const config = join(root, dir, "tsconfig.json");
  const parsed = existsSync(config)
    ? ts.getParsedCommandLineOfConfigFile(config, {}, {
        ...ts.sys,
        readDirectory: () => [],
        onUnRecoverableConfigFileDiagnostic: ({ messageText }) => {
          throw new Error(config + ": " + ts.flattenDiagnosticMessageText(messageText, "\n"));
        }
      })
    : undefined;
  const options = parsed?.options ?? {};
  options.moduleResolution = ts.ModuleResolutionKind.Bundler;
  options.customConditions = ["nodetool-dev", "browser"];
  const cache = ts.createModuleResolutionCache(root, (p) => p, options);
  const lookup = (source, spec) => {
    const result = ts.resolveModuleName(spec, source, options, ts.sys, cache).resolvedModule;
    if (result && !result.isExternalLibraryImport) {
      return fromRoot(root, result.resolvedFileName);
    }
    if (spec.startsWith(".")) {
      return fromRoot(root, resolve(dirname(source), spec));
    }
    return spec;
  };
  return { lookup, mapped: !!(options.baseUrl || options.paths || options.rootDirs) };
}

function inspectSource(file, onImport, { onNetwork, onDomLoad, mocks, text = readFileSync(file, "utf8") } = {}) {
  const ast = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const forwarding = ast.statements.length > 0 && ast.statements.every((statement) =>
    ts.isExportDeclaration(statement) && !!statement.moduleSpecifier
  );
  // Only bind files that appear to touch a browser global. A parameter
  // called fetch, or a local document value, is not a platform dependency.
  let checker;
  const getChecker = () => {
    if (!checker) {
      const options = { allowJs: true, noResolve: true, noLib: true };
      checker = ts.createProgram([file], options, {
        ...ts.createCompilerHost(options), getSourceFile: (name) => name === file ? ast : undefined
      }).getTypeChecker();
    }
    return checker;
  };
  const localDeclarations = (node) =>
    getChecker().getSymbolAtLocation(node)?.declarations?.filter((d) => d.getSourceFile() === ast) ?? [];
  const local = (node) => localDeclarations(node).length > 0;
  const checkNetwork = Boolean(onNetwork && astHasNetworkCandidate(ast));
  let assignmentsBySymbol;
  const getAssignments = (symbol) => {
    if (!assignmentsBySymbol) {
      assignmentsBySymbol = new Map();
      const collect = (node) => {
        if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
            ts.isIdentifier(node.left)) {
          const sym = getChecker().getSymbolAtLocation(node.left);
          if (sym) {
            let list = assignmentsBySymbol.get(sym);
            if (!list) { list = []; assignmentsBySymbol.set(sym, list); }
            list.push(node);
          }
        }
        ts.forEachChild(node, collect);
      };
      collect(ast);
    }
    return assignmentsBySymbol.get(symbol) ?? [];
  };
  const enclosingFunctionScope = (node) => {
    let cur = node?.parent;
    while (cur && !ts.isFunctionLike(cur) && !ts.isSourceFile(cur)) {
      cur = cur.parent;
    }
    return cur ?? ast;
  };
  const isLoopNode = (node) =>
    ts.isForStatement(node) || ts.isForInStatement(node) || ts.isForOfStatement(node) ||
    ts.isWhileStatement(node) || ts.isDoStatement(node);
  const enclosingLoops = (node, stopAt) => {
    const loops = [];
    let cur = node?.parent;
    while (cur && cur !== stopAt) {
      if (isLoopNode(cur)) { loops.push(cur); }
      cur = cur.parent;
    }
    return loops;
  };
  const isStatementListOwner = (node) =>
    ts.isBlock(node) || ts.isSourceFile(node) || ts.isCaseClause(node) || ts.isDefaultClause(node);
  const unconditionalStatementOf = (assignExpr) => {
    if (assignExpr.parent && ts.isExpressionStatement(assignExpr.parent)) {
      return assignExpr.parent;
    }
    return undefined;
  };
  /**
   * Compute reaching definition nodes (declarations and/or assignment RHS expressions)
   * for `sym` at `useNode`. An unconditional reassignment in an enclosing statement
   * chain strictly before `useNode` supersedes earlier definitions and outer-loop
   * back-edges that must pass through it on every iteration, while staying conservative
   * across branches, uncovered inner/outer loops, and closures.
   */
  const reachingDefinitions = (sym, useNode) => {
    const decls = sym.declarations?.filter((d) => d.getSourceFile() === ast) ?? [];
    const assigns = getAssignments(sym);
    if (!useNode || !assigns.length) {
      return { decls, assignRhs: assigns.map((a) => a.right) };
    }
    const useScope = enclosingFunctionScope(useNode);
    const sameScope = assigns.every((a) => enclosingFunctionScope(a) === useScope) &&
      decls.every((d) => enclosingFunctionScope(d) === useScope);
    if (!sameScope) {
      return { decls, assignRhs: assigns.map((a) => a.right) };
    }

    // Build chain of (statementListOwner, anchorStmtInList) from useNode up to useScope.
    const chain = [];
    let cur = useNode;
    while (cur && cur !== useScope) {
      if (cur.parent && isStatementListOwner(cur.parent)) {
        chain.push({ container: cur.parent, anchor: cur });
      }
      cur = cur.parent;
    }
    const useLoops = enclosingLoops(useNode, useScope);

    // Find the latest unconditional assignment OR initialized declaration statement
    // strictly before useNode along chain.
    let killPos = -1;
    let killNode;
    let killRhs;
    let killAssign;
    for (const { container, anchor } of chain) {
      const stmts = container.statements;
      const anchorIdx = stmts.indexOf(anchor);
      if (anchorIdx < 0) { continue; }
      for (let i = anchorIdx - 1; i >= 0; i--) {
        const stmt = stmts[i];
        const hitAssign = assigns.find((a) => unconditionalStatementOf(a) === stmt);
        if (hitAssign && hitAssign.end > killPos) {
          killPos = hitAssign.end;
          killNode = hitAssign;
          killRhs = hitAssign.right;
          killAssign = hitAssign;
          break;
        }
        if (ts.isVariableStatement(stmt)) {
          const hitDecl = stmt.declarationList.declarations.find(
            (d) => decls.includes(d) && d.initializer
          );
          if (hitDecl && hitDecl.end > killPos) {
            killPos = hitDecl.end;
            killNode = hitDecl;
            killRhs = hitDecl.initializer;
            killAssign = undefined;
            break;
          }
        }
      }
      if (killNode) { break; }
    }

    // Any enclosing loop that does NOT contain killNode can carry assignments after
    // useNode around its back-edge without re-executing killNode.
    const uncoveredLoops = killNode
      ? useLoops.filter((loop) => !(killNode.pos >= loop.pos && killNode.end <= loop.end))
      : useLoops;
    const outermostUncoveredLoop = uncoveredLoops.length > 0
      ? uncoveredLoops[uncoveredLoops.length - 1]
      : undefined;
    const loopBackEdgeAssigns = outermostUncoveredLoop
      ? assigns.filter((a) =>
          a !== killAssign &&
          a.pos >= outermostUncoveredLoop.pos &&
          a.end <= outermostUncoveredLoop.end &&
          a.pos >= useNode.pos
        )
      : [];

    if (killNode) {
      // Unconditional dominating kill (assignment or initialized declaration)
      // supersedes earlier decls, earlier assignments, and back-edges of any
      // loop enclosing killNode. Keep conditional/nested assignments between
      // killNode and useNode, plus back-edges of inner loops strictly nested
      // inside killNode's block.
      const intervening = assigns.filter(
        (a) => a !== killAssign && a.pos > killNode.end && a.end <= useNode.pos
      );
      return {
        decls: [],
        assignRhs: [
          killRhs,
          ...intervening.map((a) => a.right),
          ...loopBackEdgeAssigns.map((a) => a.right)
        ]
      };
    }

    // No unconditional kill before useNode: keep decls + assignments that could reach before useNode
    // (plus any enclosing-loop back-edge assignments).
    const reachable = assigns.filter(
      (a) => a.end <= useNode.pos || loopBackEdgeAssigns.includes(a)
    );
    return {
      decls,
      assignRhs: reachable.map((a) => a.right)
    };
  };
  const resolveString = (node, seen = new Set()) => {
    const expr = unwrapExpression(node);
    if (!expr) { return undefined; }
    if (ts.isStringLiteralLike(expr)) { return expr.text; }
    if (ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const left = resolveString(expr.left, seen);
      const right = resolveString(expr.right, seen);
      return left !== undefined && right !== undefined ? left + right : undefined;
    }
    if (ts.isIdentifier(expr)) {
      const sym = getChecker().getSymbolAtLocation(expr);
      if (!sym || seen.has(sym) || getAssignments(sym).length > 0) { return undefined; }
      const decls = sym.declarations?.filter((d) => d.getSourceFile() === ast) ?? [];
      if (decls.length !== 1 || !ts.isVariableDeclaration(decls[0]) || !decls[0].initializer) { return undefined; }
      const nextSeen = new Set(seen);
      nextSeen.add(sym);
      return resolveString(decls[0].initializer, nextSeen);
    }
    return undefined;
  };
  const resolveNumericIndex = (node, seen = new Set()) => {
    const expr = unwrapExpression(node);
    if (!expr) { return undefined; }
    if (ts.isNumericLiteral(expr)) {
      const n = Number(expr.text);
      return Number.isInteger(n) && n >= 0 ? n : undefined;
    }
    if (ts.isPrefixUnaryExpression(expr) && expr.operator === ts.SyntaxKind.PlusToken) {
      return resolveNumericIndex(expr.operand, seen);
    }
    if (ts.isBinaryExpression(expr) && (
      expr.operatorToken.kind === ts.SyntaxKind.PlusToken ||
      expr.operatorToken.kind === ts.SyntaxKind.MinusToken
    )) {
      const left = resolveNumericIndex(expr.left, seen);
      const right = resolveNumericIndex(expr.right, seen);
      if (left !== undefined && right !== undefined) {
        const val = expr.operatorToken.kind === ts.SyntaxKind.PlusToken ? left + right : left - right;
        return Number.isInteger(val) && val >= 0 ? val : undefined;
      }
      return undefined;
    }
    if (ts.isIdentifier(expr)) {
      const sym = getChecker().getSymbolAtLocation(expr);
      if (!sym || seen.has(sym) || getAssignments(sym).length > 0) { return undefined; }
      const decls = sym.declarations?.filter((d) => d.getSourceFile() === ast) ?? [];
      if (decls.length !== 1 || !ts.isVariableDeclaration(decls[0]) || !decls[0].initializer) { return undefined; }
      const nextSeen = new Set(seen);
      nextSeen.add(sym);
      return resolveNumericIndex(decls[0].initializer, nextSeen);
    }
    return undefined;
  };
  const memberAccessKey = (node, seen) => {
    if (ts.isPropertyAccessExpression(node)) { return node.name.text; }
    if (ts.isElementAccessExpression(node)) { return resolveString(node.argumentExpression, seen); }
    return undefined;
  };
  const typeIncludesUndefined = (typeNode, seenTypes = new Set(), typeParamMap = new Map()) => {
    if (!typeNode) { return false; }
    if (typeNode.kind === ts.SyntaxKind.UndefinedKeyword || typeNode.kind === ts.SyntaxKind.AnyKeyword ||
        typeNode.kind === ts.SyntaxKind.UnknownKeyword) {
      return true;
    }
    if (ts.isUnionTypeNode(typeNode)) {
      return typeNode.types.some((t) => typeIncludesUndefined(t, seenTypes, typeParamMap));
    }
    if (ts.isParenthesizedTypeNode(typeNode)) {
      return typeIncludesUndefined(typeNode.type, seenTypes, typeParamMap);
    }
    if (ts.isTypeReferenceNode(typeNode)) {
      if (ts.isIdentifier(typeNode.typeName) && typeParamMap.has(typeNode.typeName.text)) {
        return typeIncludesUndefined(typeParamMap.get(typeNode.typeName.text), seenTypes, new Map());
      }
      const sym = getChecker().getSymbolAtLocation(typeNode.typeName);
      if (sym && !seenTypes.has(sym)) {
        const nextSeen = new Set(seenTypes);
        nextSeen.add(sym);
        const aliasDecls = sym.declarations?.filter((d) => ts.isTypeAliasDeclaration(d)) ?? [];
        for (const aliasDecl of aliasDecls) {
          const nextParams = new Map();
          if (aliasDecl.typeParameters?.length) {
            aliasDecl.typeParameters.forEach((tp, idx) => {
              const arg = typeNode.typeArguments?.[idx] ?? tp.default;
              if (arg) { nextParams.set(tp.name.text, arg); }
            });
          }
          if (typeIncludesUndefined(aliasDecl.type, nextSeen, nextParams)) {
            return true;
          }
        }
      }
    }
    return false;
  };
  const hitMayBeUndefined = (hit, seen) => {
    if (!hit) { return true; }
    if (hit.kind === "expr") { return mayBeUndefined(hit.node, seen); }
    const valueSym = getChecker().getShorthandAssignmentValueSymbol(hit.prop);
    if (!valueSym) { return true; }
    if (!valueSym.declarations?.some((d) => d.getSourceFile() === ast)) {
      if (hit.prop.name.text === "undefined") { return true; }
      return !(GLOBAL_OBJECTS.has(hit.prop.name.text) || NETWORK_APIS.has(hit.prop.name.text));
    }
    return mayBeUndefinedSymbol(valueSym, hit.prop.name, seen);
  };
  const mayBeUndefinedSymbol = (sym, useNode, seen) => {
    if (!sym || seen.has(sym)) { return false; }
    const nextSeen = new Set(seen);
    nextSeen.add(sym);
    const { decls, assignRhs } = reachingDefinitions(sym, useNode);
    for (const decl of decls) {
      if (ts.isFunctionDeclaration(decl) || ts.isClassDeclaration(decl)) { continue; }
      if (ts.isVariableDeclaration(decl)) {
        if (!decl.initializer || mayBeUndefined(decl.initializer, nextSeen)) { return true; }
      } else if (ts.isParameter(decl)) {
        if (decl.questionToken || typeIncludesUndefined(decl.type)) { return true; }
        if (decl.initializer && mayBeUndefined(decl.initializer, nextSeen)) { return true; }
      } else if (ts.isBindingElement(decl)) {
        const bound = resolveBindingValue(decl, nextSeen);
        if (!bound) { return true; }
        if (bound.mayBeUndefined) {
          if (!decl.initializer || mayBeUndefined(decl.initializer, nextSeen)) { return true; }
        }
        if (bound.kind === "values" && bound.hits.some((h) => hitMayBeUndefined(h, nextSeen))) {
          return true;
        }
      }
    }
    for (const rhs of assignRhs) {
      if (mayBeUndefined(rhs, nextSeen)) { return true; }
    }
    return false;
  };
  const mayBeUndefined = (node, seen = new Set()) => {
    const expr = unwrapExpression(node);
    if (!expr || ts.isOmittedExpression(expr) || ts.isVoidExpression(expr)) { return true; }
    if (ts.isArrowFunction(expr) || ts.isFunctionExpression(expr) ||
        ts.isObjectLiteralExpression(expr) || ts.isArrayLiteralExpression(expr) ||
        ts.isClassExpression(expr) || ts.isNewExpression(expr) ||
        ts.isStringLiteralLike(expr) || ts.isNumericLiteral(expr) ||
        expr.kind === ts.SyntaxKind.TrueKeyword ||
        expr.kind === ts.SyntaxKind.FalseKeyword ||
        expr.kind === ts.SyntaxKind.NullKeyword) {
      return false;
    }
    if (ts.isIdentifier(expr)) {
      const declsLocal = localDeclarations(expr);
      if (!declsLocal.length) {
        if (expr.text === "undefined") { return true; }
        return !(GLOBAL_OBJECTS.has(expr.text) || NETWORK_APIS.has(expr.text));
      }
      const sym = getChecker().getSymbolAtLocation(expr);
      return mayBeUndefinedSymbol(sym, expr, seen);
    }
    if (ts.isConditionalExpression(expr)) {
      return mayBeUndefined(expr.whenTrue, seen) || mayBeUndefined(expr.whenFalse, seen);
    }
    if (ts.isBinaryExpression(expr)) {
      const op = expr.operatorToken.kind;
      if (op === ts.SyntaxKind.CommaToken) { return mayBeUndefined(expr.right, seen); }
      if (op === ts.SyntaxKind.QuestionQuestionToken) {
        return mayBeUndefined(expr.right, seen) && (
          mayBeUndefined(expr.left, seen) || unwrapExpression(expr.left)?.kind === ts.SyntaxKind.NullKeyword
        );
      }
      if (op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.AmpersandAmpersandToken) {
        return mayBeUndefined(expr.left, seen) || mayBeUndefined(expr.right, seen);
      }
    }
    if (ts.isPropertyAccessExpression(expr) || ts.isElementAccessExpression(expr)) {
      const key = memberAccessKey(expr, seen);
      if (key !== undefined) {
        if ((GLOBAL_OBJECTS.has(key) || NETWORK_APIS.has(key)) && resolveGlobalObject(expr.expression, seen)) {
          return false;
        }
        const propRes = resolveObjectProperties(expr.expression, key, seen);
        if (propRes && propRes.complete && propRes.hits.length > 0) {
          return propRes.hits.some((h) => h.kind === "expr" && mayBeUndefined(h.node, seen));
        }
        return true;
      }
      if (ts.isElementAccessExpression(expr)) {
        const idx = resolveNumericIndex(expr.argumentExpression, seen);
        if (idx !== undefined) {
          const shapes = resolveArrayShapes(expr.expression, seen);
          if (shapes && shapes.complete && shapes.arrays.length > 0) {
            return shapes.arrays.some(
              (arr) => idx >= arr.length || ts.isOmittedExpression(arr[idx]) || mayBeUndefined(arr[idx], seen)
            );
          }
        }
      }
      return true;
    }
    return true;
  };
  const combineArrayShapes = (results, allResolved) => {
    const arrays = [];
    let complete = allResolved;
    for (const res of results) {
      if (!res) { complete = false; continue; }
      if (!res.complete) { complete = false; }
      for (const arr of res.arrays) {
        if (arrays.length < 32) { arrays.push(arr); }
      }
    }
    return arrays.length > 0 ? { arrays, complete } : undefined;
  };
  /**
   * Resolve an expression to all possible array element lists (`{ arrays, complete }`)
   * across literals, spreads, conditionals, reaching definitions, bindings, and member accesses.
   */
  const resolveArrayShapes = (node, seen = new Set()) => {
    const expr = unwrapExpression(node);
    if (!expr) { return undefined; }
    if (ts.isArrayLiteralExpression(expr)) {
      let arrays = [[]];
      let complete = true;
      for (const el of expr.elements) {
        if (ts.isSpreadElement(el)) {
          const spread = resolveArrayShapes(el.expression, seen);
          if (spread && spread.arrays.length > 0) {
            if (!spread.complete) { complete = false; }
            const next = [];
            for (const prefix of arrays) {
              for (const tail of spread.arrays) {
                if (next.length < 32) { next.push([...prefix, ...tail]); }
              }
            }
            arrays = next;
          } else {
            complete = false;
            arrays = arrays.map((a) => [...a, el.expression]);
          }
        } else {
          arrays = arrays.map((a) => [...a, el]);
        }
      }
      return { arrays, complete };
    }
    if (ts.isConditionalExpression(expr)) {
      const t = resolveArrayShapes(expr.whenTrue, seen);
      const f = resolveArrayShapes(expr.whenFalse, seen);
      return combineArrayShapes([t, f], Boolean(t && f));
    }
    if (ts.isBinaryExpression(expr)) {
      const op = expr.operatorToken.kind;
      if (op === ts.SyntaxKind.CommaToken) { return resolveArrayShapes(expr.right, seen); }
      if (op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.QuestionQuestionToken) {
        const l = resolveArrayShapes(expr.left, seen);
        const r = resolveArrayShapes(expr.right, seen);
        return combineArrayShapes([l, r], Boolean(l && r));
      }
    }
    if (ts.isIdentifier(expr)) {
      const sym = getChecker().getSymbolAtLocation(expr);
      if (!sym || seen.has(sym)) { return undefined; }
      const nextSeen = new Set(seen);
      nextSeen.add(sym);
      const { decls, assignRhs } = reachingDefinitions(sym, expr);
      const results = [];
      let allResolved = decls.length + assignRhs.length > 0;
      for (const decl of decls) {
        if (ts.isVariableDeclaration(decl) || ts.isParameter(decl)) {
          if (decl.initializer) {
            const hit = resolveArrayShapes(decl.initializer, nextSeen);
            if (hit) { results.push(hit); } else { allResolved = false; }
          } else {
            allResolved = false;
          }
        } else if (ts.isBindingElement(decl)) {
          const bound = resolveBindingValue(decl, nextSeen);
          if (bound?.kind === "arrays") {
            results.push({ arrays: bound.arrays, complete: bound.complete });
          } else if (bound?.kind === "values") {
            const nested = bound.hits.map((h) => h.kind === "expr" ? resolveArrayShapes(h.node, nextSeen) : undefined);
            if (bound.mayBeUndefined && decl.initializer) {
              nested.push(resolveArrayShapes(decl.initializer, nextSeen));
            } else if (bound.mayBeUndefined) {
              allResolved = false;
            }
            const combined = combineArrayShapes(nested, !bound.mayBeUndefined && nested.every(Boolean));
            if (combined) { results.push(combined); } else { allResolved = false; }
          } else if (decl.initializer) {
            const hit = resolveArrayShapes(decl.initializer, nextSeen);
            if (hit) { results.push({ arrays: hit.arrays, complete: false }); } else { allResolved = false; }
          } else {
            allResolved = false;
          }
        } else {
          allResolved = false;
        }
      }
      for (const rhs of assignRhs) {
        const hit = resolveArrayShapes(rhs, nextSeen);
        if (hit) { results.push(hit); } else { allResolved = false; }
      }
      return combineArrayShapes(results, allResolved);
    }
    if (ts.isPropertyAccessExpression(expr) || ts.isElementAccessExpression(expr)) {
      const key = memberAccessKey(expr, seen);
      if (key !== undefined) {
        const propRes = resolveObjectProperties(expr.expression, key, seen);
        if (propRes) {
          const nested = propRes.hits.map((h) => h.kind === "expr" ? resolveArrayShapes(h.node, seen) : undefined);
          return combineArrayShapes(nested, propRes.complete && nested.every(Boolean));
        }
      } else if (ts.isElementAccessExpression(expr)) {
        const idx = resolveNumericIndex(expr.argumentExpression, seen);
        if (idx !== undefined) {
          const shapes = resolveArrayShapes(expr.expression, seen);
          if (shapes) {
            const nested = [];
            let allOk = shapes.complete;
            for (const arr of shapes.arrays) {
              if (idx < arr.length && !ts.isOmittedExpression(arr[idx])) {
                const sub = resolveArrayShapes(arr[idx], seen);
                if (sub) { nested.push(sub); } else { allOk = false; }
              } else {
                allOk = false;
              }
            }
            return combineArrayShapes(nested, allOk);
          }
        }
      }
    }
    return undefined;
  };
  const combinePropertyHits = (results, allResolved) => {
    const hits = [];
    let complete = allResolved;
    for (const res of results) {
      if (!res) { complete = false; continue; }
      if (!res.complete) { complete = false; }
      hits.push(...res.hits);
    }
    return hits.length > 0 ? { hits, complete } : undefined;
  };
  /**
   * Resolve what values or array slices a BindingElement extracts from its container,
   * tracking whether the bound slot may be `undefined` (for default-initializer gating).
   */
  const resolveBindingValue = (decl, seen) => {
    const pattern = decl.parent;
    const container = pattern.parent;
    let source;
    if ((ts.isVariableDeclaration(container) || ts.isParameter(container)) && container.initializer) {
      source = { kind: "values", hits: [{ kind: "expr", node: container.initializer }], complete: true };
    } else if (ts.isBindingElement(container)) {
      const bound = resolveBindingValue(container, seen);
      if (bound) {
        if (bound.kind === "values" && bound.mayBeUndefined && container.initializer) {
          source = {
            kind: "values",
            hits: [...bound.hits, { kind: "expr", node: container.initializer }],
            complete: bound.complete
          };
        } else {
          source = bound;
        }
      } else if (container.initializer) {
        source = { kind: "values", hits: [{ kind: "expr", node: container.initializer }], complete: false };
      }
    }
    if (!source) { return undefined; }
    if (ts.isArrayBindingPattern(pattern)) {
      let shapes;
      if (source.kind === "arrays") {
        shapes = { arrays: source.arrays, complete: source.complete };
      } else if (source.kind === "values") {
        const nested = source.hits.map((h) => h.kind === "expr" ? resolveArrayShapes(h.node, seen) : undefined);
        shapes = combineArrayShapes(nested, Boolean(source.complete) && nested.every(Boolean));
      }
      if (!shapes || shapes.arrays.length === 0) { return undefined; }
      const idx = pattern.elements.indexOf(decl);
      if (idx < 0) { return undefined; }
      if (decl.dotDotDotToken) {
        return {
          kind: "arrays",
          arrays: shapes.arrays.map((arr) => arr.slice(idx)),
          complete: shapes.complete,
          mayBeUndefined: false
        };
      }
      const hits = [];
      let slotMayBeUndefined = !shapes.complete;
      for (const arr of shapes.arrays) {
        if (idx >= arr.length || ts.isOmittedExpression(arr[idx])) {
          slotMayBeUndefined = true;
        } else {
          hits.push({ kind: "expr", node: arr[idx] });
          if (mayBeUndefined(arr[idx], seen)) {
            slotMayBeUndefined = true;
          }
        }
      }
      return { kind: "values", hits, complete: shapes.complete, mayBeUndefined: slotMayBeUndefined };
    }
    if (ts.isObjectBindingPattern(pattern)) {
      const key = decl.propertyName
        ? propertyNameText(decl.propertyName, (e) => resolveString(e, seen))
        : (ts.isIdentifier(decl.name) ? decl.name.text : undefined);
      if (!key) { return undefined; }
      if (source.kind === "values") {
        const nested = source.hits.map((h) => h.kind === "expr" ? resolveObjectProperties(h.node, key, seen) : undefined);
        const combined = combinePropertyHits(nested, Boolean(source.complete) && nested.every(Boolean));
        if (!combined) {
          return { kind: "values", hits: [], complete: false, mayBeUndefined: true };
        }
        const slotMayBeUndefined = !combined.complete || combined.hits.length === 0 ||
          combined.hits.some((h) => hitMayBeUndefined(h, seen));
        return { kind: "values", hits: combined.hits, complete: combined.complete, mayBeUndefined: slotMayBeUndefined };
      }
    }
    return undefined;
  };
  const resolveObjectProperties = (objectNode, propName, seen) => {
    const expr = unwrapExpression(objectNode);
    if (!expr || !propName) { return undefined; }
    if (ts.isObjectLiteralExpression(expr)) {
      for (let i = expr.properties.length - 1; i >= 0; i--) {
        const prop = expr.properties[i];
        if (ts.isPropertyAssignment(prop) &&
            propertyNameText(prop.name, (e) => resolveString(e, seen)) === propName) {
          return { hits: [{ kind: "expr", node: prop.initializer }], complete: true };
        }
        if (ts.isShorthandPropertyAssignment(prop) && prop.name.text === propName) {
          return { hits: [{ kind: "shorthand", prop }], complete: true };
        }
        if (ts.isSpreadAssignment(prop)) {
          const fromSpread = resolveObjectProperties(prop.expression, propName, seen);
          if (fromSpread) { return fromSpread; }
        }
      }
      return undefined;
    }
    if (ts.isConditionalExpression(expr)) {
      const t = resolveObjectProperties(expr.whenTrue, propName, seen);
      const f = resolveObjectProperties(expr.whenFalse, propName, seen);
      return combinePropertyHits([t, f], Boolean(t && f));
    }
    if (ts.isBinaryExpression(expr)) {
      const op = expr.operatorToken.kind;
      if (op === ts.SyntaxKind.CommaToken) { return resolveObjectProperties(expr.right, propName, seen); }
      if (op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.QuestionQuestionToken) {
        const l = resolveObjectProperties(expr.left, propName, seen);
        const r = resolveObjectProperties(expr.right, propName, seen);
        return combinePropertyHits([l, r], Boolean(l && r));
      }
    }
    if (ts.isIdentifier(expr)) {
      const sym = getChecker().getSymbolAtLocation(expr);
      if (!sym || seen.has(sym)) { return undefined; }
      const nextSeen = new Set(seen);
      nextSeen.add(sym);
      const { decls, assignRhs } = reachingDefinitions(sym, expr);
      const results = [];
      let allResolved = decls.length + assignRhs.length > 0;
      for (const decl of decls) {
        if ((ts.isVariableDeclaration(decl) || ts.isParameter(decl)) && decl.initializer) {
          const hit = resolveObjectProperties(decl.initializer, propName, nextSeen);
          if (hit) { results.push(hit); } else { allResolved = false; }
        } else if (ts.isBindingElement(decl)) {
          const bound = resolveBindingValue(decl, nextSeen);
          if (bound?.kind === "values") {
            const nested = bound.hits.map((h) => h.kind === "expr" ? resolveObjectProperties(h.node, propName, nextSeen) : undefined);
            if (bound.mayBeUndefined && decl.initializer) {
              nested.push(resolveObjectProperties(decl.initializer, propName, nextSeen));
            }
            const combined = combinePropertyHits(nested, !bound.mayBeUndefined && nested.every(Boolean));
            if (combined) { results.push(combined); } else { allResolved = false; }
          } else {
            allResolved = false;
          }
        } else {
          allResolved = false;
        }
      }
      for (const rhs of assignRhs) {
        const hit = resolveObjectProperties(rhs, propName, nextSeen);
        if (hit) { results.push(hit); } else { allResolved = false; }
      }
      return combinePropertyHits(results, allResolved);
    }
    return undefined;
  };
  const resolveSymbolGlobalObject = (sym, useNode, seen) => {
    if (!sym || seen.has(sym)) { return undefined; }
    const nextSeen = new Set(seen);
    nextSeen.add(sym);
    const { decls, assignRhs } = reachingDefinitions(sym, useNode);
    for (const decl of decls) {
      if ((ts.isVariableDeclaration(decl) || ts.isParameter(decl)) && decl.initializer) {
        const hit = resolveGlobalObject(decl.initializer, nextSeen);
        if (hit) { return hit; }
      } else if (ts.isBindingElement(decl)) {
        const hit = resolveGlobalObjectFromBinding(decl, nextSeen);
        if (hit) { return hit; }
      }
    }
    for (const rhs of assignRhs) {
      const hit = resolveGlobalObject(rhs, nextSeen);
      if (hit) { return hit; }
    }
    return undefined;
  };
  const resolveGlobalObjectFromProperty = (propHit, seen) => {
    if (!propHit) { return undefined; }
    if (propHit.kind === "expr") { return resolveGlobalObject(propHit.node, seen); }
    const valueSym = getChecker().getShorthandAssignmentValueSymbol(propHit.prop);
    if (!valueSym?.declarations?.some((d) => d.getSourceFile() === ast)) {
      return GLOBAL_OBJECTS.has(propHit.prop.name.text) ? propHit.prop.name.text : undefined;
    }
    return resolveSymbolGlobalObject(valueSym, propHit.prop.name, seen);
  };
  const resolveGlobalObjectFromBinding = (decl, seen) => {
    const pattern = decl.parent;
    const bound = resolveBindingValue(decl, seen);
    if (ts.isArrayBindingPattern(pattern)) {
      if (bound?.kind === "values") {
        for (const hit of bound.hits) {
          const found = resolveGlobalObjectFromProperty(hit, seen);
          if (found) { return found; }
        }
      }
      if (decl.initializer && (!bound || bound.mayBeUndefined)) {
        const fromDefault = resolveGlobalObject(decl.initializer, seen);
        if (fromDefault) { return fromDefault; }
      }
      return undefined;
    }
    if (!ts.isObjectBindingPattern(pattern)) { return undefined; }
    const key = decl.propertyName
      ? propertyNameText(decl.propertyName, (e) => resolveString(e, seen))
      : (ts.isIdentifier(decl.name) ? decl.name.text : undefined);
    if (!key) { return undefined; }
    const container = pattern.parent;
    if ((ts.isVariableDeclaration(container) || ts.isParameter(container)) && container.initializer) {
      if (GLOBAL_OBJECTS.has(key) && resolveGlobalObject(container.initializer, seen)) { return key; }
    } else if (ts.isBindingElement(container)) {
      if (GLOBAL_OBJECTS.has(key) && resolveGlobalObjectFromBinding(container, seen)) { return key; }
      const containerBound = resolveBindingValue(container, seen);
      if (containerBound?.kind === "values") {
        for (const hit of containerBound.hits) {
          if (hit.kind === "expr" && GLOBAL_OBJECTS.has(key) && resolveGlobalObject(hit.node, seen)) { return key; }
        }
      }
    }
    if (bound?.kind === "values") {
      for (const hit of bound.hits) {
        const found = resolveGlobalObjectFromProperty(hit, seen);
        if (found) { return found; }
      }
    }
    if (decl.initializer && (!bound || bound.mayBeUndefined)) {
      const fromDefault = resolveGlobalObject(decl.initializer, seen);
      if (fromDefault) { return fromDefault; }
    }
    return undefined;
  };
  const resolveGlobalObject = (node, seen = new Set()) => {
    const expr = unwrapExpression(node);
    if (!expr) { return undefined; }
    if (ts.isIdentifier(expr)) {
      const decls = localDeclarations(expr);
      if (!decls.length) { return GLOBAL_OBJECTS.has(expr.text) ? expr.text : undefined; }
      return resolveSymbolGlobalObject(getChecker().getSymbolAtLocation(expr), expr, seen);
    }
    if (ts.isPropertyAccessExpression(expr) || ts.isElementAccessExpression(expr)) {
      const key = memberAccessKey(expr, seen);
      if (key !== undefined) {
        if (GLOBAL_OBJECTS.has(key) && resolveGlobalObject(expr.expression, seen)) { return key; }
        const propRes = resolveObjectProperties(expr.expression, key, seen);
        if (propRes) {
          for (const hit of propRes.hits) {
            const found = resolveGlobalObjectFromProperty(hit, seen);
            if (found) { return found; }
          }
        }
        return undefined;
      }
      if (ts.isElementAccessExpression(expr)) {
        const idx = resolveNumericIndex(expr.argumentExpression, seen);
        if (idx !== undefined) {
          const shapes = resolveArrayShapes(expr.expression, seen);
          if (shapes) {
            for (const arr of shapes.arrays) {
              if (idx < arr.length && !ts.isOmittedExpression(arr[idx])) {
                const found = resolveGlobalObject(arr[idx], seen);
                if (found) { return found; }
              }
            }
          }
        }
      }
      return undefined;
    }
    if (ts.isBinaryExpression(expr)) {
      if (expr.operatorToken.kind === ts.SyntaxKind.CommaToken) {
        return resolveGlobalObject(expr.right, seen);
      }
      if (expr.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
          expr.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken) {
        return resolveGlobalObject(expr.left, seen) ?? resolveGlobalObject(expr.right, seen);
      }
    }
    if (ts.isConditionalExpression(expr)) {
      return resolveGlobalObject(expr.whenTrue, seen) ?? resolveGlobalObject(expr.whenFalse, seen);
    }
    return undefined;
  };
  const resolveSymbolNetwork = (sym, useNode, seen) => {
    if (!sym || seen.has(sym)) { return undefined; }
    const nextSeen = new Set(seen);
    nextSeen.add(sym);
    const { decls, assignRhs } = reachingDefinitions(sym, useNode);
    for (const decl of decls) {
      if ((ts.isVariableDeclaration(decl) || ts.isParameter(decl)) && decl.initializer) {
        const hit = resolveNetworkGlobal(decl.initializer, nextSeen);
        if (hit) { return hit; }
      } else if (ts.isBindingElement(decl)) {
        const hit = resolveNetworkFromBinding(decl, nextSeen);
        if (hit) { return hit; }
      }
    }
    for (const rhs of assignRhs) {
      const hit = resolveNetworkGlobal(rhs, nextSeen);
      if (hit) { return hit; }
    }
    return undefined;
  };
  const resolveNetworkFromProperty = (propHit, seen) => {
    if (!propHit) { return undefined; }
    if (propHit.kind === "expr") { return resolveNetworkGlobal(propHit.node, seen); }
    const valueSym = getChecker().getShorthandAssignmentValueSymbol(propHit.prop);
    if (!valueSym?.declarations?.some((d) => d.getSourceFile() === ast)) {
      return NETWORK_APIS.has(propHit.prop.name.text) ? propHit.prop.name.text : undefined;
    }
    return resolveSymbolNetwork(valueSym, propHit.prop.name, seen);
  };
  const resolveNetworkFromBinding = (decl, seen) => {
    const pattern = decl.parent;
    const bound = resolveBindingValue(decl, seen);
    if (ts.isArrayBindingPattern(pattern)) {
      if (bound?.kind === "values") {
        for (const hit of bound.hits) {
          const found = resolveNetworkFromProperty(hit, seen);
          if (found) { return found; }
        }
      }
      if (decl.initializer && (!bound || bound.mayBeUndefined)) {
        const fromDefault = resolveNetworkGlobal(decl.initializer, seen);
        if (fromDefault) { return fromDefault; }
      }
      return undefined;
    }
    if (!ts.isObjectBindingPattern(pattern)) { return undefined; }
    const key = decl.propertyName
      ? propertyNameText(decl.propertyName, (e) => resolveString(e, seen))
      : (ts.isIdentifier(decl.name) ? decl.name.text : undefined);
    if (!key) { return undefined; }
    const container = pattern.parent;
    if ((ts.isVariableDeclaration(container) || ts.isParameter(container)) && container.initializer) {
      const globalRoot = resolveGlobalObject(container.initializer, seen);
      if (globalRoot && NETWORK_APIS.has(key)) { return globalRoot + "." + key; }
    } else if (ts.isBindingElement(container)) {
      const globalRoot = resolveGlobalObjectFromBinding(container, seen);
      if (globalRoot && NETWORK_APIS.has(key)) { return globalRoot + "." + key; }
      const containerBound = resolveBindingValue(container, seen);
      if (containerBound?.kind === "values") {
        for (const hit of containerBound.hits) {
          const boundGlobal = resolveGlobalObjectFromProperty(hit, seen);
          if (boundGlobal && NETWORK_APIS.has(key)) { return boundGlobal + "." + key; }
        }
      }
    }
    if (bound?.kind === "values") {
      for (const hit of bound.hits) {
        const found = resolveNetworkFromProperty(hit, seen);
        if (found) { return found; }
      }
    }
    if (decl.initializer && (!bound || bound.mayBeUndefined)) {
      const fromDefault = resolveNetworkGlobal(decl.initializer, seen);
      if (fromDefault) { return fromDefault; }
    }
    return undefined;
  };
  const resolveNetworkGlobal = (node, seen = new Set()) => {
    const expr = unwrapExpression(node);
    if (!expr) { return undefined; }
    if (ts.isIdentifier(expr)) {
      const decls = localDeclarations(expr);
      if (!decls.length) { return NETWORK_APIS.has(expr.text) ? expr.text : undefined; }
      return resolveSymbolNetwork(getChecker().getSymbolAtLocation(expr), expr, seen);
    }
    if (ts.isPropertyAccessExpression(expr) || ts.isElementAccessExpression(expr)) {
      const key = memberAccessKey(expr, seen);
      if (key !== undefined) {
        if (NETWORK_APIS.has(key)) {
          const globalRoot = resolveGlobalObject(expr.expression, seen);
          if (globalRoot) { return globalRoot + "." + key; }
        }
        const propRes = resolveObjectProperties(expr.expression, key, seen);
        if (propRes) {
          for (const hit of propRes.hits) {
            const found = resolveNetworkFromProperty(hit, seen);
            if (found) { return found; }
          }
        }
        return undefined;
      }
      if (ts.isElementAccessExpression(expr)) {
        const idx = resolveNumericIndex(expr.argumentExpression, seen);
        if (idx !== undefined) {
          const shapes = resolveArrayShapes(expr.expression, seen);
          if (shapes) {
            for (const arr of shapes.arrays) {
              if (idx < arr.length && !ts.isOmittedExpression(arr[idx])) {
                const found = resolveNetworkGlobal(arr[idx], seen);
                if (found) { return found; }
              }
            }
          }
        }
      }
      return undefined;
    }
    if (ts.isCallExpression(expr)) {
      const callee = unwrapExpression(expr.expression);
      if (callee && (ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee)) &&
          memberAccessKey(callee, seen) === "bind") {
        return resolveNetworkGlobal(callee.expression, seen);
      }
      return undefined;
    }
    if (ts.isBinaryExpression(expr)) {
      if (expr.operatorToken.kind === ts.SyntaxKind.CommaToken) {
        return resolveNetworkGlobal(expr.right, seen);
      }
      if (expr.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
          expr.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken) {
        return resolveNetworkGlobal(expr.left, seen) ?? resolveNetworkGlobal(expr.right, seen);
      }
    }
    if (ts.isConditionalExpression(expr)) {
      return resolveNetworkGlobal(expr.whenTrue, seen) ?? resolveNetworkGlobal(expr.whenFalse, seen);
    }
    return undefined;
  };
  const dependency = (arg, dynamic) => {
    if (arg && ts.isStringLiteralLike(arg)) {
      onImport(arg.text, forwarding ? "forward" : "import");
    } else if (dynamic) {
      onImport(dynamic, "nonliteral");
    }
  };
  function inspect(node, topLevel = true) {
    if (topLevel && onDomLoad && (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node))) {
      const owner = node.expression.getText(ast);
      if (/^(?:(?:window|globalThis)\.)?(?:window|document|localStorage|sessionStorage)$/.test(owner)
          && !local(node.expression.getFirstToken(ast) ?? node.expression)) {
        onDomLoad(owner);
      }
    }
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      dependency(node.moduleSpecifier);
    } else if (ts.isExternalModuleReference(node)) {
      dependency(node.expression);
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      onImport(node.argument.literal.text, "type-query");
    } else if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const expression = node.expression;
      if (expression.kind === ts.SyntaxKind.ImportKeyword) {
        dependency(node.arguments?.[0], "import()");
      } else if (ts.isIdentifier(expression) && expression.text === "require" && !local(expression)) {
        dependency(node.arguments?.[0], "require()");
      } else if (mocks && ts.isPropertyAccessExpression(expression) && ts.isIdentifier(expression.expression) &&
          /^(?:jest|vi)$/.test(expression.expression.text) &&
          /^(?:mock|doMock|unmock|doUnmock|requireActual|requireMock|importActual|importMock|unstable_mockModule)$/.test(expression.name.text)) {
        dependency(node.arguments?.[0]);
      } else if (checkNetwork) {
        const callee = unwrapExpression(expression);
        let hit = resolveNetworkGlobal(callee);
        if (!hit && ts.isCallExpression(node) && callee &&
            (ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee))) {
          const method = memberAccessKey(callee, new Set());
          if (method === "call" || method === "apply") {
            hit = resolveNetworkGlobal(callee.expression);
          }
          if (!hit && (method === "apply" || method === "construct")) {
            const target = unwrapExpression(callee.expression);
            if (target && ts.isIdentifier(target) && target.text === "Reflect" && !local(target)) {
              hit = resolveNetworkGlobal(node.arguments?.[0]);
            }
          }
        }
        if (hit) { onNetwork(hit); }
      }
    }
    const eager = topLevel && !ts.isFunctionLike(node) && !ts.isTypeNode(node);
    ts.forEachChild(node, (child) => inspect(child, eager));
  }
  inspect(ast);
  return forwarding;
}

function packageName(spec) {
  return spec.split("/").slice(0, spec.startsWith("@") ? 2 : 1).join("/");
}

function webAliasSource(pkg, spec) {
  if (pkg?.layer !== "F3") { return undefined; }
  const { name, exports } = pkg.manifest;
  const subpath = "." + spec.slice(name.length);
  const key = matchingExport(exports ?? {}, subpath);
  const pattern = key && webAliasPattern(key, exports[key]);
  return pattern && slash(join(pkg.dir, pattern.replaceAll("*", () => subpath.slice(key.length - 1))));
}

function expectedLayer(dir) {
  if (dir === "web" || dir === "electron" || dir === "packages/ui-mui-compat") { return "F5"; }
  if (/^packages\/(protocol|gpu|canvas-core|timeline-core|timeline|storyboard|app-runtime|image-editor|model3d|presets|document-cores-wasm|document-client)$/.test(dir)) { return "F0"; }
  if (dir === "packages/canvas-stage") { return "FS"; }
  if (dir === "packages/ui") { return "F1"; }
  if (dir === "packages/editor-kit") { return "F2"; }
  if (/^packages\/[^/]+-editor$/.test(dir)) { return "F3"; }
  if (dir.startsWith("packages/editor-host-")) { return "F4"; }
  return undefined;
}

function isPublicImport(manifest, spec) {
  const subpath = "." + spec.slice(manifest.name.length);
  if (subpath.split("/").slice(1).some((part) => part === "." || part === "..")) {
    return false;
  }
  const map = manifest.exports;
  if (typeof map === "string" || !map || !Object.keys(map).some((key) => key.startsWith("."))) {
    return subpath === ".";
  }
  const best = matchingExport(map, subpath);
  return !!best && map[best] !== null;
}

function serverFiles({ manifest, dir }) {
  const paths = new Set();
  for (const entry of Object.values(manifest.imports ?? {})) {
    const node = entry?.node?.["nodetool-dev"];
    const browser = entry?.browser?.["nodetool-dev"];
    if (node?.startsWith("./src/") && browser?.startsWith("./src/") && node !== browser) {
      paths.add(slash(join(dir, node)));
    }
  }
  for (const spec of NODE_ENTRIES) {
    if (packageName(spec) !== manifest.name) { continue; }
    const target = manifest.exports?.["." + spec.slice(manifest.name.length)];
    const file = typeof target === "string" ? target : target?.["nodetool-dev"];
    if (file) { paths.add(slash(join(dir, file))); }
  }
  return paths;
}

function packageAllows(layer, target, packages, isImport = false) {
  if (isBuiltin(target) || NODE_ENTRIES.has(target)) { return false; }
  const name = packageName(target);
  if (name === "@nodetool-ai/ui-mui-compat") { return false; }
  if (isBannedBrowserUiLibrary(target)) { return false; }
  if ((layer === "F2" || layer === "F3") && isReservedF1Library(target)) { return false; }
  if (layer === "F1" && name === "@nodetool-ai/protocol") { return true; }
  if (name.startsWith("@nodetool-ai/") || packages.has(name)) {
    return BROWSER_LAYERS[layer].includes(packages.get(name)?.layer);
  }
  if (layer === "FS") {
    return isImport ? target === "react" || target === "react/jsx-runtime" : target === "react";
  }
  if ((layer === "F0" || layer === "F4") &&
      (SHARED_PEERS.has(name) || UI_FONTS.has(name) || name.startsWith("@mui/"))) { return false; }
  return layer === "F4" || !/^(?:@trpc\/|react-router(?:-dom)?$)/.test(name);
}

function scanPackage(root, packages, pkg, report) {
  const { dir, manifest, layer } = pkg;
  const fails = (file, message) => report.violations.push(file + ": " + message);
  const config = dir + "/package.json";
  const required = expectedLayer(dir);
  if (required && layer !== required) {
    fails(config, "expected nodetool.layer " + required);
  } else if (layer && layer !== "F5" && !Object.hasOwn(BROWSER_LAYERS, layer)) {
    fails(config, "invalid nodetool.layer " + layer);
  }
  if (!Object.hasOwn(BROWSER_LAYERS, layer)) { return; }
  const dependencies = runtimeDependencies(manifest);
  for (const name of dependencies) {
    if (!packageAllows(layer, name, packages)) {
      fails(config, layer + " cannot depend on " + name);
    }
  }
  for (const name of Object.keys(manifest.peerDependencies ?? {})) {
    if (!dependencies.has(name) &&
        (name === "@nodetool-ai/ui-mui-compat" ||
          isBannedBrowserUiLibrary(name) ||
          ((layer === "F2" || layer === "F3") && isReservedF1Library(name)))) {
      fails(config, layer + " cannot depend on " + name);
    }
  }
  if (layer === "F3") {
    for (const message of checkF3ExportParity(manifest)) {
      fails(config, message);
    }
  }
  if (["F1", "F2", "F3"].includes(layer)) {
    const peers = layer === "F1" ? [...SHARED_PEERS, ...UI_FONTS] : EDITOR_SHARED_PEERS;
    for (const name of peers) {
      const peer = manifest.peerDependencies?.[name];
      const webRange = packages.get("nodetool")?.manifest.dependencies?.[name];
      if (!webRange && !dependencies.has(name) && !peer) { continue; }
      const required = name === "react" || name === "react-dom";
      const optional = manifest.peerDependenciesMeta?.[name]?.optional;
      if (!peer || (required && optional) || (UI_FONTS.has(name) && !optional) ||
          manifest.dependencies?.[name] || manifest.optionalDependencies?.[name] ||
          (webRange && peer !== webRange)) {
        fails(config, "use peerDependencies for " + name + (webRange ? " " + webRange : ""));
      }
    }
  } else if (layer === "FS") {
    const peer = manifest.peerDependencies?.react;
    const webRange = packages.get("nodetool")?.manifest.dependencies?.react;
    const optional = manifest.peerDependenciesMeta?.react?.optional;
    if (!peer || optional || manifest.dependencies?.react || manifest.optionalDependencies?.react ||
        (webRange && peer !== webRange)) {
      fails(config, "use peerDependencies for react" + (webRange ? " " + webRange : ""));
    }
    for (const name of Object.keys(manifest.peerDependencies ?? {})) {
      if (name !== "react") {
        fails(config, "FS cannot declare peerDependency " + name);
      }
    }
  }
  const { lookup } = resolver(root, dir);
  const server = serverFiles(pkg);
  const initialFiles = sourceFiles(root, dir).filter((file) => !server.has(fromRoot(root, file)));
  if (!initialFiles.length) { fails(config, "inspected no browser source files"); }
  const visited = new Set(initialFiles.map((source) => fromRoot(root, source)));
  const queue = [...initialFiles];
  const enqueueTarget = (ownerFile, rawTarget) => {
    const cleanTarget = rawTarget.split(/[?#]/, 1)[0];
    if (server.has(cleanTarget)) {
      fails(ownerFile, "Node-only entry " + cleanTarget);
      return;
    }
    if (EXCLUDED_SOURCE_PATTERN.test(cleanTarget)) {
      fails(ownerFile, "production source imports excluded file " + cleanTarget);
    }
    const resolved = join(root, cleanTarget);
    if (!visited.has(cleanTarget) &&
        !cleanTarget.includes("/node_modules/") &&
        sourceExtensions.some((ext) => cleanTarget.endsWith(ext)) &&
        ts.sys.fileExists(resolved)) {
      visited.add(cleanTarget);
      queue.push(resolved);
    }
  };
  const resolveExportToSource = (target) => {
    if (target.startsWith(dir + "/src/")) {
      return ts.sys.fileExists(join(root, target)) ? target : undefined;
    }
    const builtMatch = target.match(new RegExp("^" + dir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "/(?:dist|build)/(.+)$"));
    if (!builtMatch) { return undefined; }
    const relNoExt = builtMatch[1].replace(/(?:\.d\.[cm]?ts|\.[cm]?js)$/, "");
    for (const ext of sourceExtensions) {
      const candidate = slash(join(dir, "src", relNoExt + ext));
      if (ts.sys.fileExists(join(root, candidate))) {
        return candidate;
      }
    }
    return undefined;
  };
  const allSrcFiles = ts.sys
    .readDirectory(join(root, dir, "src"), sourceExtensions, ["**/node_modules/**"])
    .filter((f) => !f.endsWith(".d.ts"))
    .sort()
    .map((abs) => fromRoot(root, abs));
  const exportedSeen = new Set();
  const recordExportedSource = (target) => {
    if (!target || server.has(target) || exportedSeen.has(target)) { return; }
    exportedSeen.add(target);
    if (EXCLUDED_SOURCE_PATTERN.test(target)) {
      fails(config, "export references excluded file " + target);
    }
    const resolved = join(root, target);
    if (!visited.has(target) &&
        !target.includes("/node_modules/") &&
        sourceExtensions.some((ext) => target.endsWith(ext)) &&
        ts.sys.fileExists(resolved)) {
      visited.add(target);
      queue.push(resolved);
    }
  };
  const matchWildcardPattern = (pattern, value) => {
    const parts = pattern.split("*");
    if (parts.length < 2) { return undefined; }
    const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    let source = "^" + esc(parts[0]) + "(.+)";
    for (let k = 1; k < parts.length; k++) {
      source += esc(parts[k]) + (k < parts.length - 1 ? "\\1" : "");
    }
    source += "$";
    const m = value.match(new RegExp(source));
    return m ? m[1] : undefined;
  };
  const expandWildcardExport = (subpathKey, entryStr, exportsMap) => {
    if (!subpathKey.includes("*") || !entryStr.includes("*")) { return; }
    const rawTarget = slash(join(dir, entryStr));
    const srcPrefix = dir + "/src/";
    const builtMatch = rawTarget.match(new RegExp("^" + dir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "/(?:dist|build)/(.+)$"));
    const candidates = [];
    if (rawTarget.startsWith(srcPrefix)) {
      const targetPattern = rawTarget.slice(srcPrefix.length);
      for (const rel of allSrcFiles) {
        const inner = rel.slice(srcPrefix.length);
        const capture = matchWildcardPattern(targetPattern, inner);
        if (capture !== undefined) {
          candidates.push({ rel, capture });
        }
      }
    } else if (builtMatch) {
      const rawBuilt = builtMatch[1];
      const builtNoExt = rawBuilt.replace(/(?:\.d\.[cm]?ts|\.[cm]?js)$/, "");
      const hasBuiltCodeExt = builtNoExt !== rawBuilt;
      for (const rel of allSrcFiles) {
        const inner = rel.slice(srcPrefix.length);
        const targetInner = hasBuiltCodeExt
          ? inner.replace(/\.(?:tsx?|mts|cts|jsx?|mjs|cjs)$/, "")
          : inner;
        const capture = matchWildcardPattern(builtNoExt, targetInner);
        if (capture !== undefined) {
          candidates.push({ rel, capture });
        }
      }
    }
    for (const { rel, capture } of candidates) {
      const concreteSubpath = subpathKey.replaceAll("*", capture);
      if (exportsMap && matchingExport(exportsMap, concreteSubpath) !== subpathKey) {
        continue;
      }
      const concreteSpec = manifest.name + concreteSubpath.slice(1);
      if (NODE_ENTRIES.has(concreteSpec)) { continue; }
      recordExportedSource(rel);
    }
  };
  const visitExportTarget = (entry, subpathKey, exportsMap) => {
    if (typeof entry === "string") {
      if (!entry.startsWith("./")) { return; }
      if (entry.includes("*")) {
        if (subpathKey) { expandWildcardExport(subpathKey, entry, exportsMap); }
        return;
      }
      const rawTarget = slash(join(dir, entry));
      if (server.has(rawTarget)) { return; }
      const target = resolveExportToSource(rawTarget);
      recordExportedSource(target);
      return;
    }
    if (entry && typeof entry === "object") {
      for (const value of Object.values(entry)) { visitExportTarget(value, subpathKey, exportsMap); }
    }
  };
  if (manifest.exports) {
    if (typeof manifest.exports === "string") {
      visitExportTarget(manifest.exports, ".", undefined);
    } else if (typeof manifest.exports === "object") {
      for (const [subpath, entry] of Object.entries(manifest.exports)) {
        if (entry === null) { continue; }
        const spec = subpath === "." ? manifest.name : manifest.name + subpath.slice(1);
        if (!NODE_ENTRIES.has(spec)) { visitExportTarget(entry, subpath, manifest.exports); }
      }
    }
  }
  for (let i = 0; i < queue.length; i++) {
    const source = queue[i];
    const file = fromRoot(root, source);
    inspectSource(source, (spec, kind) => {
      if (kind === "nonliteral") { fails(file, "nonliteral " + spec); return; }
      if (NODE_ENTRIES.has(spec)) { fails(file, "Node-only entry " + spec); return; }
      if (webAliasSource(packages.get(packageName(spec)), spec)) {
        fails(file, "web-only alias " + spec);
        return;
      }
      const target = lookup(source, spec);
      if (target.startsWith(dir + "/")) {
        enqueueTarget(file, target);
        return;
      }
      if (target !== spec || spec.startsWith(".")) {
        fails(file, "cross-workspace path " + target);
        return;
      }
      const name = packageName(spec);
      const dep = packages.get(name);
      if (dep && !isPublicImport(dep.manifest, spec)) {
        fails(file, "private subpath " + spec);
      }
      if (name === manifest.name) { return; }
      if (!packageAllows(layer, spec, packages, true)) {
        fails(file, layer + " cannot import " + spec);
      } else if ((SHARED_PEERS.has(name) || UI_FONTS.has(name)) && manifest.peerDependenciesMeta?.[name]?.optional) {
        fails(file, "cannot import optional peer " + name);
      } else if (!dependencies.has(name) && !(manifest.peerDependencies?.[name] && !dep)) {
        fails(file, "undeclared dependency " + name);
      }
    }, {
      onNetwork: ["FS", "F1", "F2", "F3"].includes(layer)
        ? (method) => fails(file, "network call must use a port: " + method)
        : undefined,
      onDomLoad: layer === "F0" ? (name) => fails(file, "DOM access at module load: " + name) : undefined
    });
  }
  report.inspectedFiles += queue.length;
}

function webRule(owner, target, packages, forwarding) {
  if (/^(?:packages|electron)\//.test(target)) { return "cross-workspace"; }
  const other = ownerOf(target);
  const legacyForward = forwarding && owner !== "workflow";
  if (other && owner !== other) { return "sibling"; }
  if (other) { return legacyForward ? "forward" : null; }
  if (forwarding && target.startsWith("web/src/editor_host/")) {
    const host = target.split("/")[3]?.toLowerCase();
    return Object.hasOwn(WEB_EDITORS, host) && host !== owner ? "sibling" : null;
  }
  if (target.startsWith("web/src/stores/")) { return "app-store"; }
  if (target.startsWith("web/src/")) { return "app"; }
  if (/^(?:@trpc\/|react-router(?:-dom)?(?:\/|$))/.test(target) || isBuiltin(target)) {
    return "host";
  }
  if (target.startsWith("@nodetool-ai/")) {
    const pkg = packages.get(packageName(target));
    if (pkg && !isPublicImport(pkg.manifest, target)) { return "private"; }
    const layer = pkg?.layer;
    if (forwarding && pkg?.manifest.name === "@nodetool-ai/" + owner + "-editor") { return null; }
    if (layer === "F3") { return "sibling"; }
    if (!["F0", "FS", "F1", "F2"].includes(layer)) { return "host"; }
  }
  return legacyForward ? "forward" : null;
}

// An editor_host adapter may itself be a barrel. Only re-exports under the
// legacy editor paths disappear when the compatibility release ends.
function classifyEditorImports(incoming, shims) {
  const groups = new Map();
  for (const edge of incoming) {
    if (!edge.specifier) { continue; }
    const helper = /^web\/src\/(?:test-utils\/|__fixtures__\/|stories\/|setupTests\.)/.test(edge.file);
    edge.consumer = shims.has(edge.file) ? "shim" : helper ? "test-helper" : "production";
    const key = [edge.owner, edge.consumer, edge.surface].join(" ");
    if (!groups.has(key)) {
      groups.set(key, { references: 0, files: new Set(), specifiers: new Set() });
    }
    const group = groups.get(key);
    ++group.references;
    group.files.add(edge.file);
    group.specifiers.add(edge.specifier);
  }
  return Object.fromEntries([...groups.keys()].sort().map((key) => {
    const { references, files, specifiers } = groups.get(key);
    return [key, { references, files: files.size, specifiers: specifiers.size }];
  }));
}

function scanWeb(root, packages, report, includeTests) {
  const { lookup, mapped } = resolver(root, "web");
  const files = sourceFiles(root, "web");
  const shims = new Set();
  for (const source of files) {
    const file = fromRoot(root, source);
    const owner = ownerOf(file);
    const record = (rule, target) => {
      const key = rule + " " + target;
      // Workflow remains an F5 app. Keep its outgoing inventory for A29
      // without claiming it is an independently installable editor.
      const inventory = owner === "workflow" ? report.workflow : report.baseline;
      const row = inventory[file] ??= {};
      row[key] = (row[key] ?? 0) + 1;
    };
    const forwarding = inspectSource(source, (spec, kind) => {
      if (kind === "nonliteral") {
        if (owner) { record("nonliteral", spec); }
        return;
      }
      if (NODE_ENTRIES.has(spec)) { report.violations.push(file + ": Node-only entry " + spec); }
      const dep = packages.get(packageName(spec));
      const alias = webAliasSource(dep, spec);
      const denied = dep && Object.hasOwn(BROWSER_LAYERS, dep.layer) && !isPublicImport(dep.manifest, spec);
      if (denied) {
        report.violations.push(file + ": private subpath " + spec);
      } else if (alias && !ts.sys.fileExists(join(root, alias))) {
        report.violations.push(file + ": missing web alias source " + alias);
      }
      const target = lookup(source, spec);
      const other = ownerOf(target);
      if (other && other !== owner) {
        report.incoming.push({ file, target, owner: other });
      } else if (spec.startsWith("@nodetool-ai/") && dep?.layer === "F3") {
        const subpath = "." + spec.slice(dep.manifest.name.length);
        const entry = dep.manifest.exports?.[subpath]?.["nodetool-dev"];
        const edge = {
          file,
          target: alias ?? (entry ? slash(join(dep.dir, entry)) : spec),
          owner: dep.dir.slice("packages/".length, -"-editor".length)
        };
        if (includeTests && !denied) {
          edge.specifier = spec;
          edge.surface = alias ? "web-only" : "public";
        }
        report.incoming.push(edge);
      }
      if (owner) {
        const rule = webRule(owner, target, packages, kind === "forward");
        if (rule) { record(rule, target); }
      }
    }, { mocks: true, onNetwork: owner ? (method) => record("network", method) : undefined });
    if (owner && owner !== "workflow") {
      if (forwarding) {
        shims.add(file);
      } else {
        report.violations.push(file + ": legacy editor files must only re-export their editor package or host");
      }
    }
  }
  report.inspectedFiles += files.length;
  const tests = compatibilityConsumers(root, lookup, mapped, shims);
  if (includeTests) {
    report.tests = tests;
    report.editorImports = classifyEditorImports(report.incoming, shims);
  }
  const violations = new Set();
  for (const { file, target } of [...report.incoming, ...tests.incoming]) {
    if (shims.has(target)) {
      violations.add(file + ": imports editor compatibility shim " + target);
    }
  }
  report.violations.push(...violations);
}

// Old editor paths remain available to external callers for one release.
// Internal tests, mocks and stories must use the same targets as the app.
function compatibilityConsumers(root, lookup, mapped, shims) {
  if (!shims.size) { return { inspectedFiles: 0, incoming: [] }; }
  const files = [
    ...ts.sys.readDirectory(join(root, "web/src"), sourceExtensions, ["**/node_modules/**"], testPatterns),
    ...ts.sys.readDirectory(join(root, "web/tests"), sourceExtensions, ["**/node_modules/**"])
  ].sort();
  const incoming = [];
  for (const source of files) {
    const file = fromRoot(root, source);
    const text = readFileSync(source, "utf8");
    // Outside an editor folder a relative path must name that folder.
    // Parse escaped specifiers and projects with path aliases unconditionally.
    if (!mapped && !ownerOf(file) && !text.includes("\\") && !editorFolders.some((dir) => text.includes(dir))) {
      continue;
    }
    inspectSource(source, (spec, kind) => {
      if (kind === "nonliteral") { return; }
      const target = lookup(source, spec);
      if (shims.has(target)) {
        incoming.push({ file, target, owner: ownerOf(target) });
      }
    }, { mocks: true, text });
  }
  return { inspectedFiles: files.length, incoming };
}

function scanOtherConsumers(root, packages, report) {
  const names = [...packages.values()].filter(({ layer, manifest }) =>
    layer === "F3" && Object.entries(manifest.exports ?? {}).some(([key, entry]) => webAliasPattern(key, entry))
  ).map(({ manifest }) => manifest.name + "/");
  if (!names.length) { return; }
  // These consumers never select the app's custom export condition. Only
  // parse files that mention a package with a workspace-only source alias.
  const roots = new Set(["electron/src", "mobile/src", "marketing/src", "examples", "plugins", "scripts"]);
  for (const { dir, layer } of packages.values()) {
    if (dir === "web") { continue; }
    if (!Object.hasOwn(BROWSER_LAYERS, layer)) { roots.add(dir + "/src"); }
    roots.add(dir + "/tests");
  }
  for (const dir of roots) {
    const files = ts.sys.readDirectory(join(root, dir), sourceExtensions,
      ["**/node_modules/**", "**/dist/**", "**/build/**"]);
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      if (!names.some((name) => text.includes(name))) { continue; }
      inspectSource(file, (spec) => {
        if (webAliasSource(packages.get(packageName(spec)), spec)) {
          report.violations.push(fromRoot(root, file) + ": web-only alias " + spec);
        }
      });
      report.inspectedFiles++;
    }
  }
}

export function baselineDifferences(current, allowed) {
  for (const baseline of [current, allowed]) {
    if (!baseline || typeof baseline !== "object" || Array.isArray(baseline) ||
        Object.values(baseline).some((row) => !row || Array.isArray(row) ||
          !Object.keys(row).length || Object.values(row).some((n) => !Number.isSafeInteger(n) || n < 1))) {
      throw new Error("Invalid editor baseline, expected positive counts by file and edge");
    }
  }
  const violations = [];
  for (const [file, row] of Object.entries(current)) {
    for (const [target, count] of Object.entries(row)) {
      const limit = allowed[file]?.[target] ?? 0;
      if (count > limit) {
        violations.push(file + ": " + target + " (" + count + " > " + limit + ")");
      }
    }
  }
  return violations;
}

export function auditEditorBoundaries(root = repoRoot, { includeTests = false } = {}) {
  const packages = workspaces(root);
  const report = { inspectedFiles: 0, incoming: [], baseline: {}, workflow: {}, violations: [] };
  scanWeb(root, packages, report, includeTests);
  for (const pkg of packages.values()) { scanPackage(root, packages, pkg, report); }
  scanOtherConsumers(root, packages, report);
  if (!report.inspectedFiles) { throw new Error("Editor audit inspected no source files"); }
  return report;
}

function baseSnapshot(ref) {
  if (!ref) {
    const remote = spawnSync("git", ["rev-parse", "--verify", "origin/main"], { cwd: repoRoot });
    if (remote.status !== 0) { return undefined; }
    ref = "origin/main";
  }
  const git = (...args) => execFileSync("git", args, { cwd: repoRoot, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const base = git("merge-base", "HEAD", ref);
  return git("ls-tree", "--name-only", base, "--", WEB_BASELINE)
    ? JSON.parse(git("show", base + ":" + WEB_BASELINE))
    : undefined;
}

function check() {
  const { values } = parseArgs({ options: {
    report: { type: "boolean" }, write: { type: "boolean" }, base: { type: "string" }
  } });
  const result = auditEditorBoundaries(repoRoot, { includeTests: values.report });
  const path = join(repoRoot, WEB_BASELINE);
  const current = JSON.parse(readFileSync(path, "utf8"));
  const previous = baseSnapshot(values.base);
  const errors = baselineDifferences(result.baseline, current);
  if (previous) { errors.push(...baselineDifferences(current, previous)); }
  if (!errors.length && values.write) {
    writeFileSync(path, JSON.stringify(result.baseline, null, 2) + "\n");
  } else if (baselineDifferences(current, result.baseline).length) {
    errors.push("Remove stale editor entries with npm run check:editor-boundaries -- --write");
  }
  errors.push(...result.violations);
  if (values.report) {
    for (const [file, row] of Object.entries({ ...result.baseline, ...result.workflow })) {
      for (const [rule, count] of Object.entries(row)) {
        console.log(ownerOf(file), file, rule, count);
      }
    }
    for (const { owner, file, target, consumer, surface, specifier } of result.incoming) {
      console.log(owner, file, "imports", target, ...(specifier ? [consumer, surface, specifier] : []));
    }
    for (const [group, { references, files, specifiers }] of Object.entries(result.editorImports)) {
      console.log("F3 totals", group, "references=" + references, "files=" + files, "specifiers=" + specifiers);
    }
    console.log("Found", result.tests.incoming.length, "compatibility imports in",
      result.tests.inspectedFiles, "test and story files");
    for (const { owner, file, target } of result.tests.incoming) {
      console.log(owner, file, "imports", target);
    }
  }
  console.log("Editor boundaries inspected", result.inspectedFiles, "source files");
  if (errors.length) {
    console.error(errors.join("\n"));
    process.exitCode = 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  check();
}
