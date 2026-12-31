#!/usr/bin/env node
/**
 * Mechanical mover and import-rewriter for extracting reusable modules from
 * `web/src/editor_host/<editor>/` into `packages/<editor>-editor/src/`.
 *
 * Pre-flight checks (--dry-run default) fail closed before touching disk:
 *   1. Destination path collisions & public export entry validation
 *   2. Strongly connected local host closure (bidirectional cycle detection)
 *   3. Web-only blockers (trpc, auth, web stores/hooks/components) & per-symbol
 *      ui_primitives / useResolvedMediaUri rewrites validated against real exports
 *   4. Post-transform destination manifest dependencies, tsconfig project
 *      references, browser-layer rules & Node built-in bans
 *   5. Destination architecture/style readiness via `inspectFileDecoupling`
 *   6. Full-repo caller discovery & rewrite (production + tests + stories + mocks)
 *   7. In-memory TypeScript semantic validation over proposed files, manifest & callers
 *
 * Usage:
 *   node scripts/migrate-host-to-package.mjs --dry-run --report
 *   node scripts/migrate-host-to-package.mjs \
 *     --from web/src/editor_host/timeline/components/pianoRoll \
 *     --to packages/timeline-editor/src/components/pianoRoll \
 *     --export ./piano-roll \
 *     --dry-run --report
 */

import { spawnSync } from "node:child_process";
import {
  accessSync,
  constants as fsConstants,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync
} from "node:fs";
import { isBuiltin } from "node:module";
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import ts from "typescript";
import {
  applyTextEdits,
  collectModuleDependencies,
  createModuleResolver,
  fromRoot,
  getPackageEntryExports,
  inspectFileDecoupling,
  listDirectorySourceFiles,
  packageName,
  parseSourceFile,
  parseTsConfig,
  readMuiReexportSymbols,
  slash
} from "./lib/editor-ast.mjs";
import {
  BROWSER_LAYERS,
  NODE_ENTRIES,
  SHARED_PEERS,
  UI_FONTS,
  isReservedF1Library,
  matchingExport,
  webAliasPattern,
  workspaces
} from "./lib/editor-packages.mjs";

function isBrowserPackageImportAllowed(layer, target, wsMap) {
  if (isBuiltin(target) || NODE_ENTRIES.has(target)) { return false; }
  const name = packageName(target);
  if ((layer === "F2" || layer === "F3") && isReservedF1Library(target)) { return false; }
  if (layer === "F1" && name === "@nodetool-ai/protocol") { return true; }
  if (name.startsWith("@nodetool-ai/") || wsMap.has(name)) {
    return (BROWSER_LAYERS[layer] ?? []).includes(wsMap.get(name)?.layer);
  }
  if (layer === "FS") {
    return target === "react" || target === "react/jsx-runtime";
  }
  if ((layer === "F0" || layer === "F4") &&
      (SHARED_PEERS.has(name) || UI_FONTS.has(name) || name.startsWith("@mui/"))) {
    return false;
  }
  return layer === "F4" || !/^(?:@trpc\/|react-router(?:-dom)?$)/.test(name);
}

const defaultRepoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const MEDIA_PRIMITIVE_SYMBOLS = new Set([
  "ResponsiveImage",
  "ResponsiveImageProps",
  "VideoPlayer",
  "VideoPlayerProps",
  "AudioPlayback",
  "AudioPlaybackProps"
]);

const WEB_ONLY_UI_SYMBOLS = new Set([
  "MediaThumbnail",
  "mediaKindFromContentType",
  "MediaThumbnailProps",
  "MediaThumbnailAsset",
  "MediaThumbnailKind"
]);

const MEDIA_HOOK_SYMBOLS = new Set([
  "useResolvedMediaUri",
  "useResolvedMedia",
  "useResolvedMediaUris",
  "useResolvedThumbnailUri",
  "MediaLocator",
  "ResolvedMedia"
]);

const KNOWN_WEB_ONLY_TOKENS = [
  "trpc",
  "useAuth",
  "AuthContext",
  "WorkspaceTabsStore",
  "GlobalChatStore",
  "AssetStore",
  "NotificationStore",
  "serverState"
];

const SOURCE_EXTS = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"]);

const REPO_CALLER_ROOTS = [
  "web",
  "packages",
  "plugins",
  "examples",
  "scripts",
  "electron",
  "mobile",
  "demo",
  "marketing"
];

const SKIP_WALK_DIRS = new Set([
  "node_modules",
  "dist",
  "build",
  ".git",
  ".next",
  ".turbo",
  "coverage",
  "out",
  ".expo",
  "ios",
  "android",
  "storybook-static"
]);

function stripExt(filePath) {
  return filePath.replace(/\.(?:tsx?|mts|cts|jsx?|mjs|cjs)$/, "");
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

function propertyKey(name) {
  if (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) { return name.text; }
  return undefined;
}

function toRelativeImportSpecifier(fromFileAbs, toFileAbs, { appendJs = true } = {}) {
  let rel = slash(relative(dirname(fromFileAbs), toFileAbs));
  if (!rel.startsWith(".")) { rel = `./${rel}`; }
  const withoutExt = stripExt(rel);
  if (!appendJs) { return withoutExt; }
  const ext = extname(toFileAbs).toLowerCase();
  if (ext === ".css" || ext === ".json") { return rel; }
  return `${withoutExt}.js`;
}

function detectQuoteAndSemicolon(raw) {
  const quote = raw.includes("'") && !raw.includes('"') ? "'" : '"';
  const semi = raw.trimEnd().endsWith(";") ? ";" : "";
  return { quote, semi };
}

function formatImportDecl(moduleSpecifier, bindings, { quote = '"', semi = ";" } = {}) {
  const allTypeOnly = bindings.length > 0 && bindings.every((b) => b.isTypeOnly);
  const parts = bindings.map((b) => {
    const prefix = b.isTypeOnly && !allTypeOnly ? "type " : "";
    return b.imported === b.local ? `${prefix}${b.local}` : `${prefix}${b.imported} as ${b.local}`;
  });
  return `import ${allTypeOnly ? "type " : ""}{ ${parts.join(", ")} } from ${quote}${moduleSpecifier}${quote}${semi}`;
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

function collectFilesUnder(absPath) {
  if (!existsSync(absPath)) { return []; }
  const st = statSync(absPath);
  if (st.isFile()) { return [absPath]; }
  const out = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (SKIP_WALK_DIRS.has(entry.name)) { continue; }
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile() && SOURCE_EXTS.has(extname(entry.name).toLowerCase()) && !entry.name.endsWith(".d.ts")) {
        out.push(full);
      }
    }
  };
  walk(absPath);
  return out.sort();
}

function findDestinationPackage(root, toAbs, wsMap) {
  const toRel = fromRoot(root, toAbs);
  for (const [name, pkg] of wsMap) {
    const prefix = `${slash(pkg.dir)}/`;
    if (toRel === slash(pkg.dir) || toRel.startsWith(prefix)) {
      return { name, ...pkg };
    }
  }
  return undefined;
}

function resolveWildcardAliasTarget(root, pkg, specifier) {
  if (!specifier.startsWith(`${pkg.name}/`)) { return undefined; }
  const subpath = `./${specifier.slice(pkg.name.length + 1)}`;
  const exportsMap = pkg.manifest.exports;
  if (!exportsMap || typeof exportsMap !== "object") { return undefined; }
  const key = matchingExport(exportsMap, subpath);
  if (!key) { return undefined; }
  const entry = exportsMap[key];
  const pattern = webAliasPattern(key, entry);
  if (!pattern) { return undefined; }
  const [keyPrefix, keySuffix] = key.split("*");
  const starMatch = subpath.slice(keyPrefix.length, subpath.length - keySuffix.length);
  const relFile = pattern.replaceAll("*", () => starMatch);
  const absFile = resolve(root, pkg.dir, relFile);
  if (existsSync(absFile)) { return absFile; }
  return undefined;
}

function resolveSpecifierWithinWeb(root, webResolver, sourceAbs, specifier) {
  const resolved = webResolver.lookup(sourceAbs, specifier);
  if (resolved !== specifier) {
    const candidate = resolve(root, resolved);
    if (existsSync(candidate) && statSync(candidate).isFile()) { return fromRoot(root, candidate); }
  }
  if (specifier.startsWith(".")) {
    const base = resolve(dirname(sourceAbs), specifier);
    const suffixes = ["", ".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", "/index.ts", "/index.tsx", "/index.js", "/index.jsx"];
    for (const suffix of suffixes) {
      const candidate = suffix === "" ? base : `${stripExt(base)}${suffix}`;
      if (existsSync(candidate) && statSync(candidate).isFile()) {
        return fromRoot(root, candidate);
      }
    }
  }
  return undefined;
}

function hostScopeRootFor(fromRel) {
  const match = /^(web\/src\/editor_host\/[^/]+)\//.exec(fromRel);
  if (match) { return match[1]; }
  const dir = slash(dirname(fromRel));
  return dir === "." ? "" : dir;
}

/**
 * Compute strongly connected closure around `moveSet` inside `scopeDir`.
 */
function analyzeHostClosure(root, scopeDir, moveSet, webResolver) {
  if (!scopeDir || !existsSync(join(root, scopeDir))) {
    return { outgoingHostDeps: [], sccExternalNodes: [], minimalClosure: [...moveSet].sort() };
  }
  const scopeFiles = listDirectorySourceFiles(root, scopeDir, { includeTests: false })
    .map((abs) => fromRoot(root, abs));
  const scopeSet = new Set(scopeFiles);
  const forward = new Map();
  const reverse = new Map();
  for (const f of scopeFiles) {
    forward.set(f, new Set());
    reverse.set(f, new Set());
  }

  for (const rel of scopeFiles) {
    const abs = resolve(root, rel);
    const sf = parseSourceFile(abs);
    for (const dep of collectModuleDependencies(sf, { includeMocks: false })) {
      const targetRel = resolveSpecifierWithinWeb(root, webResolver, abs, dep.specifier);
      if (targetRel && scopeSet.has(targetRel) && targetRel !== rel) {
        forward.get(rel).add(targetRel);
        reverse.get(targetRel).add(rel);
      }
    }
  }

  const outgoingHostDeps = new Set();
  for (const f of moveSet) {
    for (const next of forward.get(f) ?? []) {
      if (!moveSet.has(next)) { outgoingHostDeps.add(next); }
    }
  }

  const reachableFromMove = new Set();
  const queueF = [...moveSet];
  while (queueF.length > 0) {
    const cur = queueF.shift();
    for (const next of forward.get(cur) ?? []) {
      if (!reachableFromMove.has(next)) {
        reachableFromMove.add(next);
        queueF.push(next);
      }
    }
  }

  const canReachMove = new Set();
  const queueB = [...moveSet];
  while (queueB.length > 0) {
    const cur = queueB.shift();
    for (const prev of reverse.get(cur) ?? []) {
      if (!canReachMove.has(prev)) {
        canReachMove.add(prev);
        queueB.push(prev);
      }
    }
  }

  const sccExternalNodes = [...reachableFromMove]
    .filter((f) => !moveSet.has(f) && canReachMove.has(f))
    .sort();

  const minimalClosure = [...new Set([...moveSet, ...sccExternalNodes])].sort();
  return {
    outgoingHostDeps: [...outgoingHostDeps].sort(),
    sccExternalNodes,
    minimalClosure
  };
}

function collectTopLevelExports(sf) {
  let hasDefault = false;
  let hasStarReexport = false;
  const named = new Set();

  for (const stmt of sf.statements) {
    if (ts.isExportAssignment(stmt) && !stmt.isExportEquals) {
      hasDefault = true;
      continue;
    }
    if (ts.isExportDeclaration(stmt)) {
      if (!stmt.exportClause) {
        hasStarReexport = true;
      } else if (ts.isNamespaceExport(stmt.exportClause)) {
        named.add(stmt.exportClause.name.text);
      } else if (ts.isNamedExports(stmt.exportClause)) {
        for (const el of stmt.exportClause.elements) {
          if (el.name.text === "default") {
            hasDefault = true;
          } else {
            named.add(el.name.text);
          }
        }
      }
      continue;
    }
    const mods = ts.canHaveModifiers(stmt) ? ts.getModifiers(stmt) ?? [] : [];
    const isExported = mods.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
    if (!isExported) { continue; }
    if (mods.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword)) {
      hasDefault = true;
      continue;
    }
    if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        collectBindingNames(decl.name, named);
      }
    } else if (
      (ts.isFunctionDeclaration(stmt) ||
        ts.isClassDeclaration(stmt) ||
        ts.isInterfaceDeclaration(stmt) ||
        ts.isTypeAliasDeclaration(stmt) ||
        ts.isEnumDeclaration(stmt) ||
        ts.isModuleDeclaration(stmt)) &&
      stmt.name &&
      ts.isIdentifier(stmt.name)
    ) {
      named.add(stmt.name.text);
    }
  }
  return { hasDefault, hasStarReexport, named };
}

function classifyWebTarget(targetRel, specifier) {
  if (/^web\/src\/components\/ui_primitives(?:\/index)?(?:\.tsx?)?$/.test(targetRel) ||
      /(?:^|\/)components\/ui_primitives(?:\/index)?$/.test(specifier)) {
    return "ui_primitives";
  }
  if (/^web\/src\/hooks\/useResolvedMediaUri(?:\.tsx?)?$/.test(targetRel) ||
      /(?:^|\/)hooks\/useResolvedMediaUri$/.test(specifier)) {
    return "useResolvedMediaUri";
  }
  for (const token of KNOWN_WEB_ONLY_TOKENS) {
    if (targetRel.includes(token) || specifier.includes(token)) {
      return `web-only:${token}`;
    }
  }
  if (targetRel.startsWith("web/src/")) {
    return "web-only:internal";
  }
  return undefined;
}

function isStringLitNode(node) {
  return Boolean(node && ts.isStringLiteralLike(node));
}

function specifierNodeForDep(dep) {
  const n = dep.node;
  if (dep.kind === "import" || dep.kind === "export") { return n.moduleSpecifier; }
  if (dep.kind === "import-equals") { return n.moduleReference.expression; }
  if (dep.kind === "type-query") { return n.argument.literal; }
  if (dep.kind === "dynamic-import" || dep.kind === "require" || dep.kind === "mock") {
    return n.arguments[0];
  }
  return undefined;
}

function replaceStringLiteralSpan(sf, text, litNode, newSpec) {
  const start = litNode.getStart(sf);
  const end = litNode.getEnd();
  const raw = text.slice(start, end);
  const quote = raw.startsWith("'") ? "'" : '"';
  return { start, end, replacement: `${quote}${newSpec}${quote}` };
}

/**
 * Find non-exported top-level or local `const x = { ... }` declarations that
 * could be provably migrated when spread exclusively into `<ResponsiveImage>`.
 */
function findConstObjectBindings(sf) {
  const bindings = new Map();
  const exported = new Set();

  for (const stmt of sf.statements) {
    const mods = ts.canHaveModifiers(stmt) ? ts.getModifiers(stmt) ?? [] : [];
    const isExp = mods.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
    if (ts.isVariableStatement(stmt) && (stmt.declarationList.flags & ts.NodeFlags.Const)) {
      for (const decl of stmt.declarationList.declarations) {
        if (ts.isIdentifier(decl.name) && decl.initializer) {
          const init = unwrapExpr(decl.initializer);
          if (init && ts.isObjectLiteralExpression(init)) {
            if (isExp) {
              exported.add(decl.name.text);
            } else {
              bindings.set(decl.name.text, { decl, objExpr: init, scopeNode: sf });
            }
          }
        }
      }
    }
    if (ts.isExportDeclaration(stmt) && stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
      for (const el of stmt.exportClause.elements) {
        exported.add((el.propertyName ?? el.name).text);
      }
    }
  }

  for (const name of exported) {
    bindings.delete(name);
  }
  return bindings;
}

function collectLocalConstObjectsInScope(rootNode) {
  const found = [];
  function scan(node) {
    if (ts.isVariableDeclaration(node) &&
        ts.isVariableDeclarationList(node.parent) &&
        (node.parent.flags & ts.NodeFlags.Const) &&
        ts.isIdentifier(node.name) &&
        node.initializer) {
      const stmt = node.parent.parent;
      const mods = ts.canHaveModifiers(stmt) ? ts.getModifiers(stmt) ?? [] : [];
      const isExp = mods.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
      const init = unwrapExpr(node.initializer);
      if (!isExp && init && ts.isObjectLiteralExpression(init)) {
        found.push({ name: node.name.text, decl: node, objExpr: init });
      }
    }
    ts.forEachChild(node, scan);
  }
  scan(rootNode);
  return found;
}

function countIdentifierUsesOutsideDecl(sf, name, declIdent) {
  let count = 0;
  function scan(node) {
    if (ts.isIdentifier(node) && node.text === name && node !== declIdent) {
      const parent = node.parent;
      // Ignore property names like `obj.name` or `{ name: 1 }`
      if (parent && ts.isPropertyAccessExpression(parent) && parent.name === node) {
        return;
      }
      if (parent && ts.isPropertyAssignment(parent) && parent.name === node) {
        return;
      }
      if (parent && ts.isTypeReferenceNode(parent)) {
        return;
      }
      count++;
    }
    ts.forEachChild(node, scan);
  }
  scan(sf);
  return count;
}

function analyzeObjectLiteralForPreferThumbnail(objExpr) {
  let preferProp;
  let hasThumbnail = false;
  let hasUnknownSpreadOrComputed = false;

  for (const prop of objExpr.properties) {
    if (ts.isSpreadAssignment(prop)) {
      hasUnknownSpreadOrComputed = true;
    } else if (ts.isPropertyAssignment(prop)) {
      if (ts.isComputedPropertyName(prop.name)) {
        hasUnknownSpreadOrComputed = true;
      } else {
        const key = propertyKey(prop.name);
        if (key === "preferThumbnail") { preferProp = prop; }
        if (key === "thumbnail") { hasThumbnail = true; }
      }
    } else if (ts.isShorthandPropertyAssignment(prop)) {
      if (prop.name.text === "preferThumbnail") { preferProp = prop; }
      if (prop.name.text === "thumbnail") { hasThumbnail = true; }
    } else {
      hasUnknownSpreadOrComputed = true;
    }
  }
  return { preferProp, hasThumbnail, hasUnknownSpreadOrComputed };
}

function buildEditForPreferThumbnailProp(prop, sf) {
  if (ts.isPropertyAssignment(prop)) {
    return {
      start: prop.name.getStart(sf),
      end: prop.name.getEnd(),
      replacement: "thumbnail"
    };
  }
  if (ts.isShorthandPropertyAssignment(prop)) {
    return {
      start: prop.getStart(sf),
      end: prop.getEnd(),
      replacement: "thumbnail: preferThumbnail"
    };
  }
  return undefined;
}

function rewriteMovedFile({
  root,
  move,
  moveMap,
  destPkg,
  webResolver,
  uiExports,
  editorKitMediaExports,
  wsMap
}) {
  const text = readFileSync(move.srcAbs, "utf8");
  const sf = parseSourceFile(move.srcAbs, text);
  const deps = collectModuleDependencies(sf, { includeMocks: true });
  const edits = [];
  const rewrites = [];
  const webOnlyBlockers = [];
  const missingDependencies = [];
  const missingTsReferences = [];
  const illegalLayerEdges = [];
  const responsiveImageLocals = new Set();

  const declaredDeps = new Set([
    ...Object.keys(destPkg.manifest.dependencies ?? {}),
    ...Object.keys(destPkg.manifest.peerDependencies ?? {}),
    ...Object.keys(destPkg.manifest.optionalDependencies ?? {})
  ]);

  // W0-9: If tsconfig.json exists and omits `references`, treat it as an empty
  // reference set so newly required workspace references are flagged.
  const destTsConfigPath = resolve(root, destPkg.dir, "tsconfig.json");
  let destTsRefs;
  if (existsSync(destTsConfigPath)) {
    try {
      const cfgResult = ts.readConfigFile(destTsConfigPath, ts.sys.readFile);
      if (!cfgResult.error && cfgResult.config && typeof cfgResult.config === "object") {
        const rawRefs = Array.isArray(cfgResult.config.references) ? cfgResult.config.references : [];
        destTsRefs = new Set(
          rawRefs
            .filter((r) => typeof r?.path === "string")
            .map((r) => fromRoot(root, resolve(dirname(destTsConfigPath), r.path)))
        );
      }
    } catch {
      destTsRefs = undefined;
    }
  }

  for (const dep of deps) {
    const spec = dep.specifier;

    // 1. Target package's own nodetool-dev wildcard alias -> relative path inside destPkg
    const aliasAbs = resolveWildcardAliasTarget(root, destPkg, spec);
    if (aliasAbs) {
      const relSpec = toRelativeImportSpecifier(move.dstAbs, aliasAbs, { appendJs: true });
      const litNode = specifierNodeForDep(dep);
      if (isStringLitNode(litNode)) {
        edits.push(replaceStringLiteralSpan(sf, text, litNode, relSpec));
        rewrites.push({ kind: "wildcard-to-relative", from: spec, to: relSpec });
      }
      continue;
    }

    // 2. Resolve relative or web-aliased path
    const resolvedRel = resolveSpecifierWithinWeb(root, webResolver, move.srcAbs, spec);
    if (resolvedRel) {
      // Intra-move relative import: keep relative (never package self-import)
      if (moveMap.has(resolvedRel)) {
        const targetDstAbs = moveMap.get(resolvedRel).dstAbs;
        const relSpec = toRelativeImportSpecifier(move.dstAbs, targetDstAbs, { appendJs: true });
        if (relSpec !== spec) {
          const litNode = specifierNodeForDep(dep);
          if (isStringLitNode(litNode)) {
            edits.push(replaceStringLiteralSpan(sf, text, litNode, relSpec));
            rewrites.push({ kind: "intra-move-relative", from: spec, to: relSpec });
          }
        }
        continue;
      }

      const webKind = classifyWebTarget(resolvedRel, spec);
      if (webKind === "ui_primitives" && dep.kind === "import") {
        const uiBindings = [];
        const mediaBindings = [];
        const blocked = [];
        const rawStmt = text.slice(dep.node.getStart(sf), dep.node.getEnd());
        const style = detectQuoteAndSemicolon(rawStmt);

        for (const b of dep.bindings) {
          if (b.kind !== "named") {
            blocked.push({ sym: b.imported, reason: `Non-named binding "${b.imported}" from web ui_primitives cannot be mechanically split` });
            continue;
          }
          if (MEDIA_PRIMITIVE_SYMBOLS.has(b.imported)) {
            if (editorKitMediaExports.has(b.imported)) {
              mediaBindings.push(b);
              if (!b.isTypeOnly && b.imported === "ResponsiveImage") {
                responsiveImageLocals.add(b.local);
              }
            } else {
              blocked.push({
                sym: b.imported,
                reason: `Symbol "${b.imported}" is not exported by @nodetool-ai/editor-kit/media`
              });
            }
          } else if (WEB_ONLY_UI_SYMBOLS.has(b.imported)) {
            blocked.push({
              sym: b.imported,
              reason: `Symbol "${b.imported}" from web ui_primitives is web-only`
            });
          } else if (uiExports.has(b.imported)) {
            uiBindings.push(b);
          } else {
            blocked.push({
              sym: b.imported,
              reason: `Symbol "${b.imported}" from web ui_primitives is not exported by @nodetool-ai/ui`
            });
          }
        }

        for (const item of blocked) {
          webOnlyBlockers.push({
            file: move.srcRel,
            specifier: spec,
            symbol: item.sym,
            reason: item.reason
          });
        }

        if (blocked.length === 0 && (uiBindings.length > 0 || mediaBindings.length > 0)) {
          const lines = [];
          if (uiBindings.length > 0) {
            lines.push(formatImportDecl("@nodetool-ai/ui", uiBindings, style));
            rewrites.push({ kind: "ui-primitives-to-ui", from: spec, to: "@nodetool-ai/ui", symbols: uiBindings.map((b) => b.imported) });
          }
          if (mediaBindings.length > 0) {
            lines.push(formatImportDecl("@nodetool-ai/editor-kit/media", mediaBindings, style));
            rewrites.push({ kind: "ui-primitives-to-editor-kit-media", from: spec, to: "@nodetool-ai/editor-kit/media", symbols: mediaBindings.map((b) => b.imported) });
          }
          edits.push({
            start: dep.node.getStart(sf),
            end: dep.node.getEnd(),
            replacement: lines.join("\n")
          });
        }
        continue;
      }

      if (webKind === "useResolvedMediaUri" && dep.kind === "import") {
        const mapped = [];
        const rawStmt = text.slice(dep.node.getStart(sf), dep.node.getEnd());
        const style = detectQuoteAndSemicolon(rawStmt);
        let ok = true;
        for (const b of dep.bindings) {
          if (b.kind === "default") {
            if (editorKitMediaExports.has("useResolvedMediaUri")) {
              mapped.push({ imported: "useResolvedMediaUri", local: b.local, isTypeOnly: b.isTypeOnly });
            } else {
              ok = false;
              webOnlyBlockers.push({
                file: move.srcRel,
                specifier: spec,
                symbol: "useResolvedMediaUri",
                reason: `Symbol "useResolvedMediaUri" is not exported by @nodetool-ai/editor-kit/media`
              });
            }
          } else if (b.kind === "named" && MEDIA_HOOK_SYMBOLS.has(b.imported) && editorKitMediaExports.has(b.imported)) {
            mapped.push(b);
          } else {
            ok = false;
            webOnlyBlockers.push({
              file: move.srcRel,
              specifier: spec,
              symbol: b.imported,
              reason: `Symbol "${b.imported}" from ${spec} is not exported by @nodetool-ai/editor-kit/media`
            });
          }
        }
        if (ok && mapped.length > 0) {
          edits.push({
            start: dep.node.getStart(sf),
            end: dep.node.getEnd(),
            replacement: formatImportDecl("@nodetool-ai/editor-kit/media", mapped, style)
          });
          rewrites.push({ kind: "media-hook-to-editor-kit", from: spec, to: "@nodetool-ai/editor-kit/media" });
        }
        continue;
      }

      if (webKind && webKind.startsWith("web-only:")) {
        webOnlyBlockers.push({
          file: move.srcRel,
          specifier: spec,
          resolved: resolvedRel,
          reason: `Unmapped web dependency (${webKind.slice("web-only:".length)})`
        });
        continue;
      }
    }

    // 3. Unresolved relative imports pointing outside moveSet
    if (spec.startsWith(".")) {
      const lexicalRel = fromRoot(root, resolve(dirname(move.srcAbs), spec));
      const webKind = classifyWebTarget(lexicalRel, spec);
      webOnlyBlockers.push({
        file: move.srcRel,
        specifier: spec,
        resolved: lexicalRel,
        reason: webKind
          ? `Unmapped web dependency (${webKind.replace(/^web-only:/, "")})`
          : "Unresolved relative import outside move set"
      });
      continue;
    }

    if (spec.startsWith("@/")) {
      webOnlyBlockers.push({
        file: move.srcRel,
        specifier: spec,
        reason: "Unresolved web path alias (@/...) has no package mapping"
      });
    }
  }

  // Rewrite `preferThumbnail` -> `thumbnail` on migrated ResponsiveImage,
  // including provable spreads, and block unresolved spreads that may carry `preferThumbnail` (W0-8).
  if (responsiveImageLocals.size > 0) {
    const localConstObjects = collectLocalConstObjectsInScope(sf);
    const topLevelConstBindings = findConstObjectBindings(sf);
    const editedPropStarts = new Set();

    visitWithLexicalScope(sf, (node, shadowed) => {
      if (!(ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node))) { return; }
      if (!ts.isIdentifier(node.tagName)) { return; }
      const tagName = node.tagName.text;
      if (!responsiveImageLocals.has(tagName) || shadowed.has(tagName)) { return; }

      let directPreferAttr;
      let hasDirectThumbnail = false;
      const spreadAttrs = [];
      for (const attr of node.attributes.properties) {
        if (ts.isJsxSpreadAttribute(attr)) {
          spreadAttrs.push(attr);
        } else if (ts.isJsxAttribute(attr)) {
          const attrName = attr.name.getText(sf);
          if (attrName === "preferThumbnail") { directPreferAttr = attr; }
          if (attrName === "thumbnail") { hasDirectThumbnail = true; }
        }
      }

      if (directPreferAttr) {
        if (hasDirectThumbnail) {
          webOnlyBlockers.push({
            file: move.srcRel,
            specifier: "@nodetool-ai/editor-kit/media",
            symbol: "preferThumbnail",
            reason: `<${tagName}> sets both preferThumbnail and thumbnail`
          });
        } else {
          edits.push({
            start: directPreferAttr.name.getStart(sf),
            end: directPreferAttr.name.getEnd(),
            replacement: "thumbnail"
          });
          rewrites.push({ kind: "media-prop-rename", from: "preferThumbnail", to: "thumbnail" });
          hasDirectThumbnail = true;
        }
      }

      for (const spread of spreadAttrs) {
        const expr = unwrapExpr(spread.expression);
        if (!expr) { continue; }

        // Case 1: Inline object literal spread `{...{ locator, preferThumbnail: true }}`
        if (ts.isObjectLiteralExpression(expr)) {
          const info = analyzeObjectLiteralForPreferThumbnail(expr);
          if (info.hasUnknownSpreadOrComputed) {
            webOnlyBlockers.push({
              file: move.srcRel,
              specifier: "@nodetool-ai/editor-kit/media",
              symbol: "preferThumbnail",
              reason: `Inline spread on <${tagName}> contains nested spread or computed key that may carry preferThumbnail`
            });
            continue;
          }
          if (info.preferProp) {
            if (hasDirectThumbnail || info.hasThumbnail) {
              webOnlyBlockers.push({
                file: move.srcRel,
                specifier: "@nodetool-ai/editor-kit/media",
                symbol: "preferThumbnail",
                reason: `Spread on <${tagName}> conflicts with existing thumbnail prop`
              });
              continue;
            }
            const edit = buildEditForPreferThumbnailProp(info.preferProp, sf);
            if (edit && !editedPropStarts.has(edit.start)) {
              editedPropStarts.add(edit.start);
              edits.push(edit);
              rewrites.push({ kind: "media-spread-prop-rename", from: "preferThumbnail", to: "thumbnail" });
              hasDirectThumbnail = true;
            }
          }
          continue;
        }

        // Case 2: Local non-exported `const p = { ... }` used solely in this spread
        if (ts.isIdentifier(expr)) {
          const matchingConst =
            localConstObjects.find((c) => c.name === expr.text && c.decl.getEnd() < spread.getStart(sf)) ??
            (topLevelConstBindings.has(expr.text)
              ? { name: expr.text, ...topLevelConstBindings.get(expr.text) }
              : undefined);

          if (matchingConst && countIdentifierUsesOutsideDecl(sf, matchingConst.name, matchingConst.decl.name) === 1) {
            const info = analyzeObjectLiteralForPreferThumbnail(matchingConst.objExpr);
            if (!info.hasUnknownSpreadOrComputed) {
              if (!info.preferProp) {
                continue;
              }
              if (hasDirectThumbnail || info.hasThumbnail) {
                webOnlyBlockers.push({
                  file: move.srcRel,
                  specifier: "@nodetool-ai/editor-kit/media",
                  symbol: "preferThumbnail",
                  reason: `Spread "${expr.text}" on <${tagName}> conflicts with existing thumbnail prop`
                });
                continue;
              }
              const edit = buildEditForPreferThumbnailProp(info.preferProp, sf);
              if (edit && !editedPropStarts.has(edit.start)) {
                editedPropStarts.add(edit.start);
                edits.push(edit);
                rewrites.push({ kind: "media-spread-prop-rename", from: "preferThumbnail", to: "thumbnail" });
                hasDirectThumbnail = true;
              }
              continue;
            }
          }
        }

        // Case 3: Any spread that is not a closed object literal (inline or
        // single-use local `const` literal) may carry excess runtime `preferThumbnail`
        // even under a narrowed structural TS type — block conservatively (W0-8).
        webOnlyBlockers.push({
          file: move.srcRel,
          specifier: "@nodetool-ai/editor-kit/media",
          symbol: "preferThumbnail",
          reason: `Unresolved spread "{...${expr.getText(sf)}}" on <${tagName}> may carry preferThumbnail`
        });
      }
    });
  }

  const nextText = applyTextEdits(text, edits);
  const syntaxErrors = [];
  const parsedNext = parseSourceFile(move.dstAbs, nextText);
  for (const diag of parsedNext.parseDiagnostics ?? []) {
    syntaxErrors.push(ts.flattenDiagnosticMessageText(diag.messageText, "\n"));
  }

  // W0-9: Re-collect ALL post-transform dependencies so rewritten imports
  // (e.g. `@nodetool-ai/editor-kit/media`, `@nodetool-ai/ui`) and Node built-ins
  // are validated against manifest deps, tsconfig project references, and browser-layer rules.
  const postDeps = collectModuleDependencies(parsedNext, { includeMocks: true });
  const isBrowserDest = Object.hasOwn(BROWSER_LAYERS, destPkg.layer);
  const seenMissingDep = new Set();
  const seenMissingRef = new Set();
  const seenIllegalEdge = new Set();

  for (const dep of postDeps) {
    const spec = dep.specifier;
    if (spec.startsWith(".") || spec.startsWith("@/")) { continue; }

    if (isBuiltin(spec)) {
      if (isBrowserDest) {
        const edgeKey = `builtin:${spec}`;
        if (!seenIllegalEdge.has(edgeKey)) {
          seenIllegalEdge.add(edgeKey);
          illegalLayerEdges.push({
            file: move.srcRel,
            specifier: spec,
            fromLayer: destPkg.layer,
            toPackage: spec,
            toLayer: "node-builtin",
            reason: `Node built-in "${spec}" is forbidden in browser package ${destPkg.name} (${destPkg.layer})`
          });
        }
      }
      continue;
    }

    const pkg = packageName(spec);
    if (pkg === destPkg.name) { continue; }

    const targetWs = wsMap.get(pkg);
    let isIllegal = false;
    if (isBrowserDest && NODE_ENTRIES.has(spec)) {
      isIllegal = true;
      const edgeKey = `node-entry:${spec}`;
      if (!seenIllegalEdge.has(edgeKey)) {
        seenIllegalEdge.add(edgeKey);
        illegalLayerEdges.push({
          file: move.srcRel,
          specifier: spec,
          fromLayer: destPkg.layer,
          toPackage: pkg,
          toLayer: "node-only-entry",
          reason: `Node-only entry "${spec}" is forbidden in browser package ${destPkg.name} (${destPkg.layer})`
        });
      }
    } else if (isBrowserDest && !isBrowserPackageImportAllowed(destPkg.layer, spec, wsMap)) {
      isIllegal = true;
      const edgeKey = `layer:${spec}`;
      if (!seenIllegalEdge.has(edgeKey)) {
        seenIllegalEdge.add(edgeKey);
        illegalLayerEdges.push({
          file: move.srcRel,
          specifier: spec,
          fromLayer: destPkg.layer,
          toPackage: pkg,
          toLayer: targetWs?.layer ?? "disallowed"
        });
      }
    }
    if (targetWs) {
      if (!isIllegal && destTsRefs && !destTsRefs.has(slash(targetWs.dir))) {
        if (!seenMissingRef.has(pkg)) {
          seenMissingRef.add(pkg);
          missingTsReferences.push({
            file: move.srcRel,
            package: pkg,
            expectedReference: slash(targetWs.dir)
          });
        }
      }
    }

    if (!declaredDeps.has(pkg)) {
      if (!seenMissingDep.has(pkg)) {
        seenMissingDep.add(pkg);
        missingDependencies.push({ file: move.srcRel, package: pkg, specifier: spec });
      }
    }
  }

  const exportsInfo = collectTopLevelExports(parsedNext);

  return {
    ...move,
    originalText: text,
    nextText,
    edits,
    hasDefaultExport: exportsInfo.hasDefault,
    hasStarReexport: exportsInfo.hasStarReexport,
    namedExports: exportsInfo.named,
    rewrites,
    webOnlyBlockers,
    missingDependencies,
    missingTsReferences,
    illegalLayerEdges,
    syntaxErrors
  };
}

function collectRepoCallerFiles(root) {
  const files = new Set();
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (SKIP_WALK_DIRS.has(entry.name)) { continue; }
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile() && SOURCE_EXTS.has(extname(entry.name).toLowerCase()) && !entry.name.endsWith(".d.ts")) {
        files.add(full);
      }
    }
  };
  for (const rel of REPO_CALLER_ROOTS) {
    const abs = join(root, rel);
    if (existsSync(abs) && statSync(abs).isDirectory()) {
      walk(abs);
    }
  }
  return [...files].sort();
}

function normalizeExportSubpath(exportSubpath) {
  if (!exportSubpath) { return undefined; }
  if (exportSubpath === ".") { return "."; }
  return exportSubpath.startsWith("./") ? exportSubpath : `./${exportSubpath}`;
}

function computeCallerSpecifier({
  root,
  callerAbs,
  movedEntry,
  destPkg,
  exportSubpath,
  singleFileMove
}) {
  const callerRel = fromRoot(root, callerAbs);
  const destSrcPrefix = `${slash(destPkg.dir)}/src/`;
  if (callerRel.startsWith(destSrcPrefix)) {
    return toRelativeImportSpecifier(callerAbs, movedEntry.dstAbs, { appendJs: true });
  }
  const normalizedExport = normalizeExportSubpath(exportSubpath);
  if (normalizedExport) {
    const cleanSubpath = normalizedExport === "." ? "" : `/${normalizedExport.slice(2)}`;
    return `${destPkg.name}${cleanSubpath}`;
  }
  const relFromSrc = slash(relative(resolve(root, destPkg.dir, "src"), movedEntry.dstAbs));
  const withoutExt = stripExt(relFromSrc);
  if (singleFileMove && withoutExt === "index") {
    return destPkg.name;
  }
  return `${destPkg.name}/${withoutExt}`;
}

function shouldAttemptWebResolve(specifier, pathPrefixes) {
  if (specifier.startsWith(".") || specifier.startsWith("@/") || specifier.startsWith("src/") || specifier.startsWith("web/")) {
    return true;
  }
  for (const prefix of pathPrefixes) {
    if (specifier.startsWith(prefix)) { return true; }
  }
  return false;
}

const RELATIVE_RESOLVE_SUFFIXES = [
  "",
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  "/index.ts",
  "/index.tsx",
  "/index.js",
  "/index.jsx"
];

function resolveRelativeToMoveMap(root, sourceAbs, specifier, moveMap) {
  const base = resolve(dirname(sourceAbs), specifier);
  const baseRel = fromRoot(root, base);
  if (moveMap.has(baseRel)) { return baseRel; }
  const stripped = stripExt(baseRel);
  const isExtensionless = stripped === baseRel;

  // Walk in TypeScript resolution priority order: file matches (`block.ts`)
  // take precedence over directory index matches (`block/index.ts`). If an
  // unmoved file already exists at a higher-priority candidate, stop so we
  // never hijack an import that resolves to that sibling file (W0-11).
  for (const suffix of RELATIVE_RESOLVE_SUFFIXES) {
    if (suffix === "") { continue; }
    if (suffix.startsWith("/") && !isExtensionless) { continue; }
    const candRel = suffix.startsWith("/") ? `${baseRel}${suffix}` : `${stripped}${suffix}`;
    if (moveMap.has(candRel)) { return candRel; }
    const candAbs = resolve(root, candRel);
    if (existsSync(candAbs) && statSync(candAbs).isFile()) {
      return undefined;
    }
  }
  return undefined;
}

function findAndRewriteCallers({
  root,
  moveMap,
  destPkg,
  exportSubpath,
  webResolver
}) {
  const callerFiles = collectRepoCallerFiles(root);
  const singleFileMove = moveMap.size === 1;
  const callerUpdates = [];
  const syntaxErrors = [];

  const pathPrefixes = Object.keys(webResolver.options?.paths ?? {}).map((k) => {
    const star = k.indexOf("*");
    return star === -1 ? k : k.slice(0, star);
  });

  for (const callerAbs of callerFiles) {
    const callerRel = fromRoot(root, callerAbs);
    if (moveMap.has(callerRel)) { continue; }
    const text = readFileSync(callerAbs, "utf8");
    // Lossless quick skip: every dependency form matched by collectModuleDependencies
    // requires at least one of these tokens in source text.
    if (
      !text.includes("import") &&
      !text.includes("export") &&
      !text.includes("require") &&
      !text.includes("mock") &&
      !text.includes("Mock")
    ) {
      continue;
    }

    const sf = parseSourceFile(callerAbs, text);
    const deps = collectModuleDependencies(sf, { includeMocks: true });
    const edits = [];
    const matched = [];

    for (const dep of deps) {
      if (!shouldAttemptWebResolve(dep.specifier, pathPrefixes)) { continue; }
      const targetRel = dep.specifier.startsWith(".")
        ? resolveRelativeToMoveMap(root, callerAbs, dep.specifier, moveMap)
        : resolveSpecifierWithinWeb(root, webResolver, callerAbs, dep.specifier);
      if (!targetRel || !moveMap.has(targetRel)) { continue; }
      const movedEntry = moveMap.get(targetRel);
      const nextSpec = computeCallerSpecifier({
        root,
        callerAbs,
        movedEntry,
        destPkg,
        exportSubpath,
        singleFileMove
      });
      const litNode = specifierNodeForDep(dep);
      if (isStringLitNode(litNode) && nextSpec !== dep.specifier) {
        edits.push(replaceStringLiteralSpan(sf, text, litNode, nextSpec));
        matched.push({
          kind: dep.kind,
          from: dep.specifier,
          to: nextSpec,
          target: targetRel,
          bindings: dep.bindings.map((b) => ({ kind: b.kind, imported: b.imported }))
        });
      }
    }

    if (edits.length > 0) {
      const nextText = applyTextEdits(text, edits);
      const parsedNext = parseSourceFile(callerAbs, nextText);
      const errs = (parsedNext.parseDiagnostics ?? []).map((d) =>
        ts.flattenDiagnosticMessageText(d.messageText, "\n")
      );
      if (errs.length > 0) {
        syntaxErrors.push({ file: callerRel, errors: errs });
      }
      callerUpdates.push({
        file: callerRel,
        absPath: callerAbs,
        originalText: text,
        nextText,
        edits,
        matches: matched
      });
    }
  }

  return { callerUpdates, syntaxErrors };
}

function isConditionalRootExports(exportsVal) {
  if (!exportsVal || typeof exportsVal !== "object" || Array.isArray(exportsVal)) { return false; }
  const keys = Object.keys(exportsVal);
  return keys.length > 0 && keys.every((k) => !k.startsWith("."));
}

function extractExportTargetRel(entry) {
  if (typeof entry === "string") { return entry; }
  if (entry && typeof entry === "object") {
    for (const cond of ["nodetool-dev", "import", "default", "types"]) {
      if (typeof entry[cond] === "string") { return entry[cond]; }
    }
  }
  return undefined;
}

function resolveManifestExportEntry(root, destPkg, subpath, manifestOverride) {
  const manifest = manifestOverride ?? destPkg.manifest;
  const exportsVal = manifest.exports;
  if (!exportsVal) { return { exists: false }; }

  if (typeof exportsVal === "string") {
    if (subpath === ".") {
      return {
        exists: true,
        key: ".",
        raw: exportsVal,
        targetRel: exportsVal,
        targetAbs: resolve(root, destPkg.dir, exportsVal),
        isWildcard: false,
        excluded: false
      };
    }
    return { exists: false };
  }

  if (isConditionalRootExports(exportsVal)) {
    if (subpath === ".") {
      const targetRel = extractExportTargetRel(exportsVal);
      return {
        exists: true,
        key: ".",
        raw: exportsVal,
        targetRel,
        targetAbs: targetRel ? resolve(root, destPkg.dir, targetRel) : undefined,
        isWildcard: false,
        excluded: false
      };
    }
    return { exists: false };
  }

  if (typeof exportsVal === "object") {
    const key = matchingExport(exportsVal, subpath);
    if (!key) { return { exists: false }; }
    const entry = exportsVal[key];
    if (entry === null) {
      return { exists: true, key, raw: null, excluded: true, isWildcard: key.includes("*") };
    }
    const rawTarget = extractExportTargetRel(entry);
    if (!rawTarget) {
      return { exists: true, key, raw: entry, excluded: false, isWildcard: key.includes("*") };
    }
    if (key.includes("*")) {
      const [prefix, suffix] = key.split("*");
      const starMatch = subpath.slice(prefix.length, subpath.length - suffix.length);
      const expanded = rawTarget.replaceAll("*", starMatch);
      return {
        exists: true,
        key,
        raw: entry,
        targetRel: expanded,
        targetAbs: resolve(root, destPkg.dir, expanded),
        isWildcard: true,
        excluded: false
      };
    }
    return {
      exists: true,
      key,
      raw: entry,
      targetRel: rawTarget,
      targetAbs: resolve(root, destPkg.dir, rawTarget),
      isWildcard: false,
      excluded: false
    };
  }
  return { exists: false };
}

function exportTargetMatchesDst(root, destPkg, targetRel, dstAbs) {
  if (!targetRel) { return false; }
  const dstRelFromPkg = `./${slash(relative(resolve(root, destPkg.dir), dstAbs))}`;
  if (resolve(root, destPkg.dir, targetRel) === dstAbs) { return true; }
  const expectedDistJs = dstRelFromPkg
    .replace(/^\.\/src\//, "./dist/")
    .replace(/\.(?:tsx?|mts|cts)$/, ".js");
  const expectedDistDts = dstRelFromPkg
    .replace(/^\.\/src\//, "./dist/")
    .replace(/\.(?:tsx?|mts|cts)$/, ".d.ts");
  return targetRel === dstRelFromPkg || targetRel === expectedDistJs || targetRel === expectedDistDts;
}

function planDestinationPackageExport(root, destPkg, exportSubpath, primaryDstAbs) {
  const pkgJsonPath = resolve(root, destPkg.dir, "package.json");
  const originalText = readFileSync(pkgJsonPath, "utf8");
  const manifest = JSON.parse(originalText);

  const normalizedKey = normalizeExportSubpath(exportSubpath);
  if (!normalizedKey) {
    return { updated: false, absPath: pkgJsonPath, originalText, nextText: originalText, manifest };
  }

  const relSrc = `./${slash(relative(resolve(root, destPkg.dir), primaryDstAbs))}`;
  const relDistBase = relSrc.replace(/^\.\/src\//, "./dist/").replace(/\.(?:tsx?|mts|cts)$/, "");

  // W0-6: Preserve string or conditional root `exports` by wrapping under `"."` instead of clobbering into `{}`
  if (!manifest.exports) {
    manifest.exports = {};
  } else if (typeof manifest.exports === "string" || isConditionalRootExports(manifest.exports)) {
    manifest.exports = { ".": manifest.exports };
  }

  if (!Object.hasOwn(manifest.exports, normalizedKey)) {
    manifest.exports[normalizedKey] = {
      "nodetool-dev": relSrc,
      types: `${relDistBase}.d.ts`,
      import: `${relDistBase}.js`,
      default: `${relDistBase}.js`
    };
    const nextText = `${JSON.stringify(manifest, null, 2)}\n`;
    return { updated: true, absPath: pkgJsonPath, originalText, nextText, manifest };
  }
  return { updated: false, absPath: pkgJsonPath, originalText, nextText: originalText, manifest };
}

function resolveWorkspaceTargetFile(root, wsMap, specifier, manifestOverrides, virtualExists, { preferDistDtsForOtherPkgs, destPkgName } = {}) {
  const pkg = packageName(specifier);
  const ws = wsMap.get(pkg);
  if (!ws) { return undefined; }
  const manifest = manifestOverrides?.get(pkg) ?? ws.manifest;
  const subpath = specifier === pkg ? "." : `./${specifier.slice(pkg.length + 1)}`;
  const entry = resolveManifestExportEntry(root, ws, subpath, manifest);
  if (!entry.exists || entry.excluded || !entry.targetAbs) { return undefined; }

  const candidates = [];
  // For non-destination workspace packages, prefer prebuilt `.d.ts` declarations
  // when available so TS validation does not compile the entire monorepo from source (W0-7).
  if (preferDistDtsForOtherPkgs && pkg !== destPkgName && entry.raw && typeof entry.raw === "object" && typeof entry.raw.types === "string") {
    let typesRel = entry.raw.types;
    if (entry.isWildcard && entry.key?.includes("*")) {
      const [prefix, suffix] = entry.key.split("*");
      const starMatch = subpath.slice(prefix.length, subpath.length - suffix.length);
      typesRel = typesRel.replaceAll("*", starMatch);
    }
    candidates.push(resolve(root, ws.dir, typesRel));
  }
  candidates.push(entry.targetAbs);
  if (entry.targetRel?.startsWith("./dist/")) {
    const srcBase = resolve(root, ws.dir, entry.targetRel.replace(/^\.\/dist\//, "./src/").replace(/\.(?:js|d\.ts)$/, ""));
    candidates.push(`${srcBase}.ts`, `${srcBase}.tsx`, `${srcBase}.mts`, `${srcBase}.js`, `${srcBase}.jsx`);
  }
  for (const cand of candidates) {
    if (virtualExists(cand)) {
      return cand;
    }
  }
  return undefined;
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

function getWorkspaceEntryExports(root, packageDir, subpath = ".") {
  const pkgJsonPath = join(root, packageDir, "package.json");
  if (!existsSync(pkgJsonPath)) { return new Set(); }
  const manifest = JSON.parse(readFileSync(pkgJsonPath, "utf8"));
  const entry = resolveManifestExportEntry(root, { dir: packageDir, manifest }, subpath, manifest);
  if (!entry.exists || entry.excluded || !entry.targetAbs || !existsSync(entry.targetAbs)) {
    return getPackageEntryExports(root, packageDir, subpath);
  }
  const parsed = parseTsConfig(join(root, packageDir, "tsconfig.json"));
  const options = {
    ...(parsed?.options ?? {}),
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    customConditions: ["nodetool-dev", "browser"],
    noEmit: true,
    skipLibCheck: true,
    noLib: true,
    types: []
  };
  const program = ts.createProgram([entry.targetAbs], options);
  const checker = program.getTypeChecker();
  const sf = program.getSourceFile(entry.targetAbs);
  if (!sf) { return new Set(); }
  const sym = checker.getSymbolAtLocation(sf);
  if (!sym) { return new Set(); }
  return new Set(checker.getExportsOfModule(sym).map((e) => e.getName()));
}

function createVirtualCompilerHost(root, options, wsMap, {
  virtualFiles = new Map(),
  deletedFiles = new Set(),
  manifestOverrides = new Map(),
  webPathsOriginDir,
  diskSourceCache,
  destPkgName
} = {}) {
  const baseHost = ts.createCompilerHost(options);
  const virtualDirs = new Set();
  for (const abs of virtualFiles.keys()) {
    let dir = dirname(abs);
    while (dir && !virtualDirs.has(dir)) {
      virtualDirs.add(dir);
      const parent = dirname(dir);
      if (parent === dir) { break; }
      dir = parent;
    }
  }
  const fileExists = (f) => {
    const abs = resolve(f);
    if (deletedFiles.has(abs)) { return false; }
    if (virtualFiles.has(abs)) { return true; }
    return baseHost.fileExists(f);
  };
  const directoryExists = (d) => {
    const abs = resolve(d);
    if (virtualDirs.has(abs)) { return true; }
    return baseHost.directoryExists ? baseHost.directoryExists(d) : false;
  };
  const readFile = (f) => {
    const abs = resolve(f);
    if (deletedFiles.has(abs)) { return undefined; }
    if (virtualFiles.has(abs)) { return virtualFiles.get(abs); }
    return baseHost.readFile(f);
  };

  const host = {
    ...baseHost,
    fileExists,
    directoryExists,
    readFile,
    realpath: (p) => {
      const abs = resolve(p);
      if (virtualFiles.has(abs) || virtualDirs.has(abs)) { return abs; }
      return baseHost.realpath ? baseHost.realpath(p) : p;
    },
    getSourceFile: (f, langVersion, onError) => {
      const abs = resolve(f);
      if (deletedFiles.has(abs)) { return undefined; }
      if (virtualFiles.has(abs)) {
        return ts.createSourceFile(f, virtualFiles.get(abs), langVersion, true);
      }
      if (diskSourceCache) {
        const key = `${abs}::${langVersion}`;
        if (diskSourceCache.has(key)) { return diskSourceCache.get(key); }
        const sf = getCachedBaseSourceFile(baseHost, f, langVersion, onError);
        if (sf) { diskSourceCache.set(key, sf); }
        return sf;
      }
      return getCachedBaseSourceFile(baseHost, f, langVersion, onError);
    },
    resolveModuleNames: (moduleNames, containingFile) => {
      const containingAbs = resolve(containingFile);
      const isWebFile = webPathsOriginDir
        ? containingAbs.startsWith(`${webPathsOriginDir}/`) || containingAbs.startsWith(`${webPathsOriginDir}\\`)
        : true;
      const effectiveOptions = isWebFile
        ? options
        : { ...options, paths: undefined, baseUrl: undefined };

      return moduleNames.map((name) => {
        const wsTarget = resolveWorkspaceTargetFile(root, wsMap, name, manifestOverrides, fileExists, {
          preferDistDtsForOtherPkgs: Boolean(destPkgName),
          destPkgName
        });
        if (wsTarget) {
          return {
            resolvedFileName: wsTarget,
            extension: tsExtensionForFile(wsTarget),
            isExternalLibraryImport: false
          };
        }
        // If this is a workspace package whose exports do NOT match the specifier,
        // return undefined so TypeScript reports TS2307 instead of falling through to disk.
        if (!name.startsWith(".") && !name.startsWith("@/")) {
          const pkg = packageName(name);
          if (wsMap.has(pkg)) {
            return undefined;
          }
        }
        const resolved = ts.resolveModuleName(name, containingFile, effectiveOptions, host).resolvedModule;
        return resolved;
      });
    }
  };
  return host;
}

const JS_CALLER_EXTS = new Set([".js", ".jsx", ".mjs", ".cjs"]);

function resolveJsCallerTarget(root, callerAbs, spec, wsMap, manifestOverrides, fileExists) {
  if (spec.startsWith(".")) {
    const base = resolve(dirname(callerAbs), spec);
    const stripped = stripExt(base);
    const isExtensionless = stripped === base;
    for (const suffix of RELATIVE_RESOLVE_SUFFIXES) {
      if (suffix.startsWith("/") && !isExtensionless) { continue; }
      const cand = suffix === ""
        ? base
        : suffix.startsWith("/")
          ? `${base}${suffix}`
          : `${stripped}${suffix}`;
      if (fileExists(cand)) { return cand; }
    }
    return undefined;
  }
  return resolveWorkspaceTargetFile(root, wsMap, spec, manifestOverrides, fileExists);
}

/**
 * In-memory TypeScript semantic validation over proposed moved files,
 * generated barrels, updated package.json exports, and rewritten callers (W0-7).
 */
function verifyHostMigrationWithTypeScript({
  root,
  movedAnalyses,
  generatedFiles,
  callerUpdates,
  manifestPlan,
  destPkg,
  wsMap
}) {
  const parsedWeb = parseTsConfig(join(root, "web/tsconfig.json"));
  const parsedDest = parseTsConfig(join(root, destPkg.dir, "tsconfig.json"));
  const options = {
    ...(parsedDest?.options ?? {}),
    ...(parsedWeb?.options ?? {}),
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    customConditions: ["nodetool-dev", "browser"],
    jsx: parsedWeb?.options?.jsx ?? parsedDest?.options?.jsx ?? ts.JsxEmit.ReactJSX,
    noEmit: true,
    skipLibCheck: true,
    maxNodeModuleJsDepth: 0
  };
  const webDirAbs = resolve(root, "web");
  const diskSourceCache = new Map();

  const collectDiags = (program, fileAbs) => {
    const sf = program.getSourceFile(fileAbs);
    if (!sf) { return []; }
    return [
      ...program.getSyntacticDiagnostics(sf),
      ...program.getSemanticDiagnostics(sf)
    ].map((d) => {
      const message = ts.flattenDiagnosticMessageText(d.messageText, "\n");
      return { code: d.code, message, key: `${d.code}:${message}` };
    });
  };

  // BEFORE program: original files on disk. Dropped before creating afterProgram
  // so two full TypeCheckers are never pinned simultaneously in memory (W0-7).
  const tsCallerUpdates = callerUpdates.filter((c) => !JS_CALLER_EXTS.has(extname(c.absPath).toLowerCase()));
  const jsCallerUpdates = callerUpdates.filter((c) => JS_CALLER_EXTS.has(extname(c.absPath).toLowerCase()));

  const beforeDiagsByFile = new Map();
  {
    const beforeFiles = [
      ...movedAnalyses.map((m) => resolve(m.srcAbs)),
      ...tsCallerUpdates.map((c) => resolve(c.absPath))
    ];
    const beforeHost = createVirtualCompilerHost(root, options, wsMap, {
      webPathsOriginDir: webDirAbs,
      diskSourceCache,
      destPkgName: destPkg.name
    });
    const beforeProgram = ts.createProgram(beforeFiles, options, beforeHost);
    for (const m of movedAnalyses) {
      beforeDiagsByFile.set(resolve(m.dstAbs), collectDiags(beforeProgram, resolve(m.srcAbs)));
    }
    for (const c of tsCallerUpdates) {
      beforeDiagsByFile.set(resolve(c.absPath), collectDiags(beforeProgram, resolve(c.absPath)));
    }
    for (const g of generatedFiles) {
      beforeDiagsByFile.set(resolve(g.dstAbs), []);
    }
  }

  // AFTER program: moved files at dstAbs, generated barrels, updated callers, updated manifest, srcAbs deleted
  const virtualFiles = new Map();
  const deletedFiles = new Set();
  for (const m of movedAnalyses) {
    deletedFiles.add(resolve(m.srcAbs));
    virtualFiles.set(resolve(m.dstAbs), m.nextText);
  }
  for (const g of generatedFiles) {
    virtualFiles.set(resolve(g.dstAbs), g.text);
  }
  for (const c of tsCallerUpdates) {
    virtualFiles.set(resolve(c.absPath), c.nextText);
  }
  const manifestOverrides = new Map();
  if (manifestPlan) {
    virtualFiles.set(resolve(manifestPlan.absPath), manifestPlan.nextText);
    manifestOverrides.set(destPkg.name, manifestPlan.manifest);
  }

  const afterHost = createVirtualCompilerHost(root, options, wsMap, {
    virtualFiles,
    deletedFiles,
    manifestOverrides,
    webPathsOriginDir: webDirAbs,
    diskSourceCache,
    destPkgName: destPkg.name
  });

  // Resolve targets imported by JS/MJS/JSX/CJS callers so their exports can be
  // checked against afterProgram's TypeChecker even when tsconfig has allowJs: false (W0-7).
  const jsCallerTargets = new Set();
  for (const c of jsCallerUpdates) {
    for (const m of c.matches) {
      const targetAbs = resolveJsCallerTarget(root, c.absPath, m.to, wsMap, manifestOverrides, afterHost.fileExists);
      if (targetAbs) { jsCallerTargets.add(resolve(targetAbs)); }
    }
  }

  const afterFiles = [
    ...new Set([
      ...movedAnalyses.map((m) => resolve(m.dstAbs)),
      ...generatedFiles.map((g) => resolve(g.dstAbs)),
      ...tsCallerUpdates.map((c) => resolve(c.absPath)),
      ...jsCallerTargets
    ])
  ];
  const afterProgram = ts.createProgram(afterFiles, options, afterHost);

  const regressions = [];
  const tsCheckedAfterFiles = [
    ...movedAnalyses.map((m) => resolve(m.dstAbs)),
    ...generatedFiles.map((g) => resolve(g.dstAbs)),
    ...tsCallerUpdates.map((c) => resolve(c.absPath))
  ];
  for (const fileAbs of tsCheckedAfterFiles) {
    const beforeCounts = new Map();
    for (const d of beforeDiagsByFile.get(fileAbs) ?? []) {
      beforeCounts.set(d.key, (beforeCounts.get(d.key) ?? 0) + 1);
    }
    for (const d of collectDiags(afterProgram, fileAbs)) {
      const remaining = beforeCounts.get(d.key) ?? 0;
      if (remaining > 0) {
        beforeCounts.set(d.key, remaining - 1);
      } else {
        regressions.push({
          file: fromRoot(root, fileAbs),
          code: d.code,
          message: d.message
        });
      }
    }
  }

  // Explicit binding validation for JS/JSX/MJS/CJS callers (W0-7)
  if (jsCallerUpdates.length > 0) {
    const checker = afterProgram.getTypeChecker();
    for (const c of jsCallerUpdates) {
      for (const m of c.matches) {
        const targetAbs = resolveJsCallerTarget(root, c.absPath, m.to, wsMap, manifestOverrides, afterHost.fileExists);
        if (!targetAbs) {
          regressions.push({
            file: c.file,
            code: 2307,
            message: `Cannot find module '${m.to}' or its corresponding type declarations.`
          });
          continue;
        }
        const targetSf = afterProgram.getSourceFile(resolve(targetAbs));
        const modSym = targetSf ? checker.getSymbolAtLocation(targetSf) : undefined;
        const exportedNames = modSym
          ? new Set(checker.getExportsOfModule(modSym).map((s) => s.getName()))
          : new Set();
        for (const binding of m.bindings ?? []) {
          if (binding.kind === "named" && binding.imported && !exportedNames.has(binding.imported)) {
            regressions.push({
              file: c.file,
              code: 2305,
              message: `Module '"${m.to}"' has no exported member '${binding.imported}'.`
            });
          } else if (binding.kind === "default" && !exportedNames.has("default")) {
            regressions.push({
              file: c.file,
              code: 1192,
              message: `Module '"${m.to}"' has no default export.`
            });
          }
        }
      }
    }
  }

  diskSourceCache.clear();
  return regressions;
}

function isGitTracked(root, relPath) {
  const res = spawnSync("git", ["ls-files", "--error-unmatch", relPath], {
    cwd: root,
    encoding: "utf8"
  });
  return res.status === 0;
}

function nearestExistingDir(dirPath) {
  let cur = resolve(dirPath);
  while (!existsSync(cur)) {
    const parent = dirname(cur);
    if (parent === cur) { break; }
    cur = parent;
  }
  return cur;
}

function assertWritableTargetFile(absPath) {
  if (!existsSync(absPath)) {
    throw new Error(`Expected target file does not exist: ${absPath}`);
  }
  if (!statSync(absPath).isFile()) {
    throw new Error(`Target path is not a regular file: ${absPath}`);
  }
  accessSync(absPath, fsConstants.W_OK);
}

function validateApplyPermissions({ movedAnalyses, generatedFiles, callerUpdates, manifestPlan }) {
  for (const m of movedAnalyses) {
    assertWritableTargetFile(m.srcAbs);
    accessSync(dirname(m.srcAbs), fsConstants.W_OK);
    accessSync(nearestExistingDir(dirname(m.dstAbs)), fsConstants.W_OK);
  }
  for (const g of generatedFiles) {
    accessSync(nearestExistingDir(dirname(g.dstAbs)), fsConstants.W_OK);
  }
  for (const c of callerUpdates) {
    assertWritableTargetFile(c.absPath);
  }
  if (manifestPlan?.updated) {
    assertWritableTargetFile(manifestPlan.absPath);
  }
}

function moveFileAtomically(root, srcAbs, dstAbs, journal) {
  mkdirSync(dirname(dstAbs), { recursive: true });
  const srcRel = fromRoot(root, srcAbs);
  const dstRel = fromRoot(root, dstAbs);
  if (isGitTracked(root, srcRel)) {
    const res = spawnSync("git", ["mv", srcRel, dstRel], { cwd: root, encoding: "utf8" });
    if (res.status !== 0) {
      throw new Error(
        `git mv failed for ${srcRel} -> ${dstRel} (exit ${res.status}): ${(res.stderr || res.stdout || "").trim()}`
      );
    }
    journal.moves.push({ srcAbs, dstAbs, git: true, srcRel, dstRel });
    return;
  }
  renameSync(srcAbs, dstAbs);
  journal.moves.push({ srcAbs, dstAbs, git: false, srcRel, dstRel });
}

export function rollbackJournal(root, journal) {
  const rollbackErrors = [];
  for (let i = journal.writes.length - 1; i >= 0; i--) {
    const w = journal.writes[i];
    try {
      if (w.kind === "create") {
        if (existsSync(w.absPath)) {
          unlinkSync(w.absPath);
        }
      } else if (w.previousText !== undefined) {
        writeFileSync(w.absPath, w.previousText, "utf8");
      }
    } catch (err) {
      rollbackErrors.push({ step: "restore-write", path: w.absPath, error: err });
    }
  }
  for (let i = journal.moves.length - 1; i >= 0; i--) {
    const m = journal.moves[i];
    try {
      if (m.git) {
        const res = spawnSync("git", ["mv", m.dstRel, m.srcRel], { cwd: root, encoding: "utf8" });
        if (res.status !== 0) {
          rollbackErrors.push({
            step: "git-mv-rollback",
            path: m.dstRel,
            error: new Error(
              `git mv rollback failed for ${m.dstRel} -> ${m.srcRel} (exit ${res.status}): ${(res.stderr || res.stdout || "").trim()}`
            )
          });
        }
      } else if (existsSync(m.dstAbs)) {
        mkdirSync(dirname(m.srcAbs), { recursive: true });
        renameSync(m.dstAbs, m.srcAbs);
      }
    } catch (err) {
      rollbackErrors.push({ step: "move-rollback", path: m.dstRel, error: err });
    }
  }
  return rollbackErrors;
}

/**
 * Scan `web/src/editor_host/<editor>/` subdirectories when invoked without
 * `--from`/`--to` so `--dry-run --report` produces an actionable inventory.
 */
export function scanHostInventory(root = defaultRepoRoot) {
  const hostRoot = join(root, "web/src/editor_host");
  if (!existsSync(hostRoot)) {
    return { mode: "inventory", editors: [], totals: { files: 0, styleDebtFiles: 0, muiCoreBindings: 0, sxTotal: 0 } };
  }
  const muiReexportSymbols = readMuiReexportSymbols(root);
  const editors = [];
  let totalFiles = 0;
  let totalStyleDebtFiles = 0;
  let totalMuiCore = 0;
  let totalSx = 0;

  for (const entry of readdirSync(hostRoot, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory() || entry.name === "__tests__") { continue; }
    const relDir = `web/src/editor_host/${entry.name}`;
    const files = listDirectorySourceFiles(root, relDir, { includeTests: false });
    let styleDebtFiles = 0;
    let muiCoreBindings = 0;
    let muiIconBindings = 0;
    let emotionImports = 0;
    let sxTotal = 0;

    for (const abs of files) {
      const { metrics } = inspectFileDecoupling(abs, { muiReexportSymbols });
      const fileDebt =
        metrics.muiCoreBindings +
        metrics.muiIconBindings +
        metrics.emotionImports +
        metrics.emotionPragmas +
        metrics.sxDynamic +
        metrics.sxStatic +
        metrics.muiClassSelectors;
      if (fileDebt > 0) { styleDebtFiles++; }
      muiCoreBindings += metrics.muiCoreBindings;
      muiIconBindings += metrics.muiIconBindings;
      emotionImports += metrics.emotionImports;
      sxTotal += metrics.sxDynamic + metrics.sxStatic;
    }

    editors.push({
      editor: entry.name,
      dir: relDir,
      files: files.length,
      styleDebtFiles,
      muiCoreBindings,
      muiIconBindings,
      emotionImports,
      sxTotal
    });
    totalFiles += files.length;
    totalStyleDebtFiles += styleDebtFiles;
    totalMuiCore += muiCoreBindings;
    totalSx += sxTotal;
  }

  return {
    mode: "inventory",
    editors,
    totals: {
      files: totalFiles,
      styleDebtFiles: totalStyleDebtFiles,
      muiCoreBindings: totalMuiCore,
      sxTotal: totalSx
    }
  };
}

export function runMigrateHostToPackage({
  root = defaultRepoRoot,
  fromPath,
  toPath,
  exportSubpath,
  apply = false,
  allowStyleDebt = false
} = {}) {
  if (!fromPath && !toPath) {
    return scanHostInventory(root);
  }
  if (!fromPath || !toPath) {
    throw new Error("Both --from and --to are required when moving host files.");
  }

  const fromAbs = isAbsolute(fromPath) ? fromPath : resolve(root, fromPath);
  const toAbs = isAbsolute(toPath) ? toPath : resolve(root, toPath);
  if (!existsSync(fromAbs)) {
    throw new Error(`Source path does not exist: ${fromPath}`);
  }

  const wsMap = workspaces(root);
  const destPkg = findDestinationPackage(root, toAbs, wsMap);
  if (!destPkg) {
    throw new Error(`Destination path is not inside a workspace package: ${toPath}`);
  }

  const srcStat = statSync(fromAbs);
  const srcFiles = collectFilesUnder(fromAbs);
  if (srcFiles.length === 0) {
    throw new Error(`No source files found under: ${fromPath}`);
  }

  const moves = srcFiles.map((srcAbs) => {
    const srcRel = fromRoot(root, srcAbs);
    const dstAbs = srcStat.isFile()
      ? toAbs
      : resolve(toAbs, relative(fromAbs, srcAbs));
    const dstRel = fromRoot(root, dstAbs);
    return { srcAbs, srcRel, dstAbs, dstRel };
  });

  const moveMap = new Map(moves.map((m) => [m.srcRel, m]));
  const moveSet = new Set(moveMap.keys());
  const collisions = moves.filter((m) => existsSync(m.dstAbs)).map((m) => m.dstRel);

  const webResolver = createModuleResolver(root, "web");
  const uiPkg = wsMap.get("@nodetool-ai/ui");
  const uiExports = getWorkspaceEntryExports(root, uiPkg?.dir ?? "packages/ui", ".");
  const editorKitPkg = wsMap.get("@nodetool-ai/editor-kit");
  const editorKitMediaExports = editorKitPkg
    ? getWorkspaceEntryExports(root, editorKitPkg.dir, "./media")
    : new Set();
  const muiReexportSymbols = readMuiReexportSymbols(root);

  const scopeDir = hostScopeRootFor(fromRoot(root, fromAbs));
  const closure = analyzeHostClosure(root, scopeDir, moveSet, webResolver);

  const movedAnalyses = moves.map((move) =>
    rewriteMovedFile({
      root,
      move,
      moveMap,
      destPkg,
      webResolver,
      uiExports,
      editorKitMediaExports,
      wsMap
    })
  );

  // W0-6 & W0-7: Export collision, barrel generation, and public export entry validation
  const normalizedExport = normalizeExportSubpath(exportSubpath);
  const exportCollisions = [];
  const exportConflicts = [];
  const generatedFiles = [];
  let primaryDstAbs;

  if (normalizedExport) {
    const defaultExportFiles = movedAnalyses.filter((m) => m.hasDefaultExport).map((m) => m.srcRel);
    if (moves.length > 1 && defaultExportFiles.length > 1) {
      exportCollisions.push({
        exportSubpath: normalizedExport,
        files: defaultExportFiles,
        reason: "Multiple moved files declare default exports behind one barrel export"
      });
    }

    if (moves.length === 1) {
      primaryDstAbs = movedAnalyses[0].dstAbs;
    } else {
      const existingIndex = movedAnalyses.find(
        (m) => m.dstAbs === join(toAbs, "index.ts") || m.dstAbs === join(toAbs, "index.tsx")
      );
      if (existingIndex) {
        primaryDstAbs = existingIndex.dstAbs;
      } else {
        // Generate barrel index.ts exposing all moved files (W0-7)
        const barrelAbs = join(toAbs, "index.ts");
        const barrelRel = fromRoot(root, barrelAbs);
        if (existsSync(barrelAbs) || existsSync(join(toAbs, "index.tsx"))) {
          collisions.push(barrelRel);
        }

        // Check for named export symbol collisions across files in the barrel
        const symbolOwners = new Map();
        for (const m of movedAnalyses) {
          for (const sym of m.namedExports) {
            if (!symbolOwners.has(sym)) { symbolOwners.set(sym, []); }
            symbolOwners.get(sym).push(m.srcRel);
          }
        }
        for (const [sym, files] of symbolOwners) {
          if (files.length > 1) {
            exportCollisions.push({
              exportSubpath: normalizedExport,
              symbol: sym,
              files,
              reason: `Multiple moved files export "${sym}" behind generated barrel "${normalizedExport}"`
            });
          }
        }

        const barrelLines = [];
        for (const m of movedAnalyses) {
          const relSpec = toRelativeImportSpecifier(barrelAbs, m.dstAbs, { appendJs: true });
          if (m.hasDefaultExport) {
            barrelLines.push(`export { default } from "${relSpec}";`);
          }
          if (m.namedExports.size > 0 || m.hasStarReexport || !m.hasDefaultExport) {
            barrelLines.push(`export * from "${relSpec}";`);
          }
        }
        const barrelText = `${barrelLines.length > 0 ? barrelLines.join("\n") : "export {};"}\n`;
        generatedFiles.push({ dstAbs: barrelAbs, dstRel: barrelRel, text: barrelText });
        primaryDstAbs = barrelAbs;
      }
    }

    // W0-6: Reject occupied `--export` key pointing to a different target,
    // including wildcard exports (e.g. `./*`) that already resolve to an existing file on disk.
    const existingExport = resolveManifestExportEntry(root, destPkg, normalizedExport);
    if (existingExport.exists) {
      if (!existingExport.isWildcard) {
        if (
          existingExport.excluded ||
          !exportTargetMatchesDst(root, destPkg, existingExport.targetRel, primaryDstAbs)
        ) {
          exportConflicts.push({
            exportSubpath: normalizedExport,
            existingTarget: existingExport.raw,
            expectedTarget: `./${slash(relative(resolve(root, destPkg.dir), primaryDstAbs))}`,
            reason: `Export "${normalizedExport}" is already occupied in ${destPkg.name}/package.json by a different target`
          });
        }
      } else if (existingExport.excluded) {
        exportConflicts.push({
          exportSubpath: normalizedExport,
          existingTarget: null,
          expectedTarget: `./${slash(relative(resolve(root, destPkg.dir), primaryDstAbs))}`,
          reason: `Export "${normalizedExport}" is excluded by wildcard rule "${existingExport.key}" in ${destPkg.name}/package.json`
        });
      } else if (
        existingExport.targetRel &&
        !exportTargetMatchesDst(root, destPkg, existingExport.targetRel, primaryDstAbs)
      ) {
        const wildcardCandidates = [];
        if (existingExport.targetAbs) { wildcardCandidates.push(existingExport.targetAbs); }
        if (existingExport.targetRel.startsWith("./dist/")) {
          const srcBase = resolve(
            root,
            destPkg.dir,
            existingExport.targetRel.replace(/^\.\/dist\//, "./src/").replace(/\.(?:js|d\.ts)$/, "")
          );
          wildcardCandidates.push(`${srcBase}.ts`, `${srcBase}.tsx`, `${srcBase}.mts`, `${srcBase}.js`, `${srcBase}.jsx`);
        }
        const shadowedExisting = wildcardCandidates.find((p) => existsSync(p) && statSync(p).isFile());
        if (shadowedExisting) {
          exportConflicts.push({
            exportSubpath: normalizedExport,
            existingTarget: `./${slash(relative(resolve(root, destPkg.dir), shadowedExisting))}`,
            expectedTarget: `./${slash(relative(resolve(root, destPkg.dir), primaryDstAbs))}`,
            reason: `Export "${normalizedExport}" would shadow existing file resolved by wildcard "${existingExport.key}" in ${destPkg.name}/package.json`
          });
        }
      }
    }
  }

  const manifestPlan = normalizedExport && primaryDstAbs && exportConflicts.length === 0
    ? planDestinationPackageExport(root, destPkg, normalizedExport, primaryDstAbs)
    : undefined;

  // Destination style readiness audit on post-rewrite text
  const styleIssues = [];
  for (const m of movedAnalyses) {
    const { metrics } = inspectFileDecoupling(m.dstAbs, { text: m.nextText, muiReexportSymbols });
    const nonZero = Object.fromEntries(
      Object.entries(metrics).filter(([, count]) => count > 0)
    );
    if (Object.keys(nonZero).length > 0) {
      styleIssues.push({ file: m.dstRel, metrics: nonZero });
    }
  }

  // Repo-wide caller discovery & rewrite (W0-11)
  const { callerUpdates, syntaxErrors: callerSyntaxErrors } = findAndRewriteCallers({
    root,
    moveMap,
    destPkg,
    exportSubpath: normalizedExport,
    webResolver
  });

  // W0-6: If moving without `--export`, verify every external caller's rewritten specifier
  // actually resolves through an existing export in destPkg's package.json to the moved file!
  const destSrcPrefix = `${slash(destPkg.dir)}/src/`;
  if (!normalizedExport) {
    const seenMissingExport = new Set();
    for (const caller of callerUpdates) {
      if (caller.file.startsWith(destSrcPrefix)) { continue; }
      for (const match of caller.matches) {
        const movedEntry = moveMap.get(match.target);
        if (!movedEntry) { continue; }
        const subpath = match.to === destPkg.name
          ? "."
          : `./${match.to.slice(destPkg.name.length + 1)}`;
        const existing = resolveManifestExportEntry(root, destPkg, subpath);
        const matchesDst =
          existing.exists &&
          !existing.excluded &&
          exportTargetMatchesDst(root, destPkg, existing.targetRel, movedEntry.dstAbs);
        if (!matchesDst) {
          const key = `${subpath}::${movedEntry.dstRel}`;
          if (!seenMissingExport.has(key)) {
            seenMissingExport.add(key);
            exportConflicts.push({
              exportSubpath: subpath,
              caller: caller.file,
              specifier: match.to,
              target: movedEntry.dstRel,
              reason: `External caller "${caller.file}" requires unexported subpath "${match.to}" in ${destPkg.name}/package.json (pass --export <subpath>)`
            });
          }
        }
      }
    }
  }

  const webOnlyBlockers = movedAnalyses.flatMap((m) => m.webOnlyBlockers);
  const missingDependencies = movedAnalyses.flatMap((m) => m.missingDependencies);
  const missingTsReferences = movedAnalyses.flatMap((m) => m.missingTsReferences);
  const illegalLayerEdges = movedAnalyses.flatMap((m) => m.illegalLayerEdges);
  const syntaxErrors = [
    ...movedAnalyses.filter((m) => m.syntaxErrors.length > 0).map((m) => ({ file: m.dstRel, errors: m.syntaxErrors })),
    ...callerSyntaxErrors
  ];

  // W0-7: In-memory TypeScript semantic validation over proposed moved files + generated barrel + manifest + callers
  let typeRegressions = [];
  if (syntaxErrors.length === 0 && collisions.length === 0 && exportConflicts.length === 0) {
    typeRegressions = verifyHostMigrationWithTypeScript({
      root,
      movedAnalyses,
      generatedFiles,
      callerUpdates,
      manifestPlan,
      destPkg,
      wsMap
    });
  }

  const blockers = [
    ...collisions.map((p) => ({ kind: "destination-collision", detail: p })),
    ...closure.sccExternalNodes.map((p) => ({ kind: "scc-cycle", detail: p })),
    ...closure.outgoingHostDeps
      .filter((p) => !closure.sccExternalNodes.includes(p))
      .map((p) => ({ kind: "unselected-host-dep", detail: p })),
    ...webOnlyBlockers.map((b) => ({ kind: "web-only-blocker", detail: b })),
    ...missingDependencies.map((d) => ({ kind: "missing-dependency", detail: d })),
    ...missingTsReferences.map((r) => ({ kind: "missing-ts-reference", detail: r })),
    ...illegalLayerEdges.map((e) => ({ kind: "illegal-layer-edge", detail: e })),
    ...exportCollisions.map((c) => ({ kind: "export-collision", detail: c })),
    ...exportConflicts.map((c) => ({ kind: "export-conflict", detail: c })),
    ...syntaxErrors.map((e) => ({ kind: "syntax-error", detail: e })),
    ...typeRegressions.map((r) => ({ kind: "type-regression", detail: r })),
    ...(allowStyleDebt ? [] : styleIssues.map((s) => ({ kind: "style-readiness", detail: s })))
  ];

  let appliedMoves = 0;
  let updatedCallers = 0;
  let updatedPackageExport = false;

  if (apply && blockers.length === 0) {
    // W0-10: Stage/validate writability of all target paths before touching disk
    validateApplyPermissions({ movedAnalyses, generatedFiles, callerUpdates, manifestPlan });

    const journal = { moves: [], writes: [] };
    try {
      for (const m of movedAnalyses) {
        moveFileAtomically(root, m.srcAbs, m.dstAbs, journal);
        if (m.nextText !== m.originalText) {
          writeFileSync(m.dstAbs, m.nextText, "utf8");
          journal.writes.push({ kind: "overwrite", absPath: m.dstAbs, previousText: m.originalText });
        }
        appliedMoves++;
      }
      for (const g of generatedFiles) {
        mkdirSync(dirname(g.dstAbs), { recursive: true });
        writeFileSync(g.dstAbs, g.text, { encoding: "utf8", flag: "wx" });
        journal.writes.push({ kind: "create", absPath: g.dstAbs });
      }
      for (const caller of callerUpdates) {
        writeFileSync(caller.absPath, caller.nextText, "utf8");
        journal.writes.push({ kind: "overwrite", absPath: caller.absPath, previousText: caller.originalText });
        updatedCallers++;
      }
      if (manifestPlan?.updated) {
        writeFileSync(manifestPlan.absPath, manifestPlan.nextText, "utf8");
        journal.writes.push({
          kind: "overwrite",
          absPath: manifestPlan.absPath,
          previousText: manifestPlan.originalText
        });
        updatedPackageExport = true;
      }
    } catch (error) {
      const rollbackErrors = rollbackJournal(root, journal);
      if (rollbackErrors.length > 0) {
        error.rollbackErrors = rollbackErrors;
      }
      throw error;
    }
  }

  return {
    mode: apply ? "apply" : "dry-run",
    from: fromRoot(root, fromAbs),
    to: fromRoot(root, toAbs),
    destinationPackage: destPkg.name,
    exportSubpath: normalizedExport ?? null,
    summary: {
      movedFiles: moves.length,
      generatedFiles: generatedFiles.length,
      appliedMoves,
      callerFiles: callerUpdates.length,
      updatedCallers,
      updatedPackageExport,
      collisions: collisions.length,
      sccExternalNodes: closure.sccExternalNodes.length,
      outgoingHostDeps: closure.outgoingHostDeps.length,
      webOnlyBlockers: webOnlyBlockers.length,
      missingDependencies: missingDependencies.length,
      missingTsReferences: missingTsReferences.length,
      illegalLayerEdges: illegalLayerEdges.length,
      exportCollisions: exportCollisions.length,
      exportConflicts: exportConflicts.length,
      typeRegressions: typeRegressions.length,
      styleReadinessIssues: styleIssues.length,
      totalBlockers: blockers.length,
      ready: blockers.length === 0
    },
    collisions,
    closure,
    webOnlyBlockers,
    missingDependencies,
    missingTsReferences,
    illegalLayerEdges,
    exportCollisions,
    exportConflicts,
    typeRegressions,
    generatedFiles: generatedFiles.map((g) => g.dstRel),
    styleIssues,
    rewrites: movedAnalyses.flatMap((m) => m.rewrites.map((r) => ({ file: m.dstRel, ...r }))),
    callers: callerUpdates.map((c) => ({ file: c.file, matches: c.matches })),
    blockers
  };
}

function formatReport(report) {
  if (report.mode === "inventory") {
    const lines = [
      "migrate-host-to-package (dry-run host inventory)",
      `  total host files     : ${report.totals.files}`,
      `  files w/ style debt  : ${report.totals.styleDebtFiles}`,
      `  muiCoreBindings      : ${report.totals.muiCoreBindings}`,
      `  sx attributes        : ${report.totals.sxTotal}`,
      "",
      "Subsystems under web/src/editor_host/:"
    ];
    for (const e of report.editors) {
      lines.push(
        `  ${e.editor.padEnd(14)} files=${String(e.files).padStart(3)}  ` +
        `styleDebtFiles=${String(e.styleDebtFiles).padStart(3)}  ` +
        `muiCore=${String(e.muiCoreBindings).padStart(3)}  ` +
        `icons=${String(e.muiIconBindings).padStart(3)}  ` +
        `emotion=${String(e.emotionImports).padStart(2)}  ` +
        `sx=${String(e.sxTotal).padStart(3)}`
      );
    }
    return lines.join("\n");
  }

  const s = report.summary;
  const lines = [
    `migrate-host-to-package (${report.mode})`,
    `  from                  : ${report.from}`,
    `  to                    : ${report.to} (${report.destinationPackage})`,
    `  files in move set     : ${s.movedFiles}`,
    `  generated barrels     : ${s.generatedFiles}`,
    `  repo callers found    : ${s.callerFiles}`,
    `  collisions            : ${s.collisions}`,
    `  SCC cycle nodes       : ${s.sccExternalNodes}`,
    `  outgoing host deps    : ${s.outgoingHostDeps}`,
    `  web-only blockers     : ${s.webOnlyBlockers}`,
    `  missing dependencies  : ${s.missingDependencies}`,
    `  missing ts references : ${s.missingTsReferences}`,
    `  illegal layer edges   : ${s.illegalLayerEdges}`,
    `  export conflicts      : ${s.exportConflicts}`,
    `  type regressions      : ${s.typeRegressions}`,
    `  style readiness issues: ${s.styleReadinessIssues}`,
    `  ready to apply        : ${s.ready ? "yes" : "no"}`
  ];
  if (report.closure.sccExternalNodes.length > 0) {
    lines.push("", "Minimal strongly connected closure needed:");
    for (const f of report.closure.minimalClosure) { lines.push(`  ${f}`); }
  }
  if (report.webOnlyBlockers.length > 0) {
    lines.push("", "Web-only blockers (sample):");
    for (const b of report.webOnlyBlockers.slice(0, 15)) {
      lines.push(`  ${b.file}: ${b.specifier} — ${b.reason}`);
    }
  }
  if (report.exportConflicts.length > 0) {
    lines.push("", "Export conflicts:");
    for (const c of report.exportConflicts.slice(0, 15)) {
      lines.push(`  ${c.exportSubpath}: ${c.reason}`);
    }
  }
  if (report.typeRegressions.length > 0) {
    lines.push("", "TypeScript semantic regressions (sample):");
    for (const r of report.typeRegressions.slice(0, 15)) {
      lines.push(`  ${r.file}: TS${r.code} ${r.message}`);
    }
  }
  return lines.join("\n");
}

function runCli() {
  const { values } = parseArgs({
    options: {
      from: { type: "string" },
      to: { type: "string" },
      export: { type: "string" },
      "dry-run": { type: "boolean", default: false },
      apply: { type: "boolean", default: false },
      write: { type: "boolean", default: false },
      "allow-style-debt": { type: "boolean", default: false },
      report: { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      root: { type: "string" }
    }
  });

  const apply = Boolean(values.apply || values.write) && !values["dry-run"];
  const root = values.root ? resolve(values.root) : defaultRepoRoot;
  const report = runMigrateHostToPackage({
    root,
    fromPath: values.from,
    toPath: values.to,
    exportSubpath: values.export,
    apply,
    allowStyleDebt: Boolean(values["allow-style-debt"])
  });

  if (values.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(formatReport(report));
  }

  if (apply && report.mode !== "inventory" && !report.summary.ready) {
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  runCli();
}
