import { existsSync, readFileSync } from "node:fs";
import { dirname, extname, join, relative, resolve } from "node:path";
import ts from "typescript";
import { BROWSER_LAYERS, isReservedF1Library, matchingExport, workspaces } from "./editor-packages.mjs";

export const SOURCE_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];
export const TEST_PATTERNS = [
  "**/__tests__/**/*",
  "**/__mocks__/**/*",
  "**/*.test.*",
  "**/*.spec.*",
  "**/*.stories.*"
];
export const EXCLUDED_SOURCE_PATTERN = /(?:^|\/)(?:__tests__|__mocks__)\/|\.(?:test|spec|stories)\.[^/]+$/;

export const MUI_SLOT_PROP_NAMES = new Set([
  "slotProps",
  "componentsProps",
  "paperSx",
  "anchorOrigin",
  "transformOrigin",
  "inputProps",
  "InputProps",
  "FormHelperTextProps",
  "MenuProps",
  "SelectProps",
  "TooltipProps"
]);

const MUI_ICON_PATTERN = /^@mui\/icons-material(?:\/|$)/;
const MUI_ANY_PATTERN = /^@mui\//;
const EMOTION_PATTERN = /^@emotion\//;
const LEGACY_UI_PATTERN = /^@nodetool-ai\/ui\/legacy(?:\/|$)/;
const EMOTION_PRAGMA_PATTERN = /@jsxImportSource\s+@emotion\/react\b/g;
const MUI_CLASS_PATTERN = /\.Mui[A-Za-z0-9_-]*/g;
const REACT_DOM_PATTERN = /^react-dom(?:\/|$)/;
const MOCK_METHODS = new Set([
  "mock",
  "doMock",
  "unmock",
  "doUnmock",
  "requireActual",
  "requireMock",
  "importActual",
  "importMock",
  "unstable_mockModule"
]);

export const slash = (path) => path.replaceAll("\\", "/");
export const fromRoot = (root, absPath) => slash(relative(root, absPath));

export function isMuiCoreModule(specifier) {
  return MUI_ANY_PATTERN.test(specifier) && !MUI_ICON_PATTERN.test(specifier);
}

export function isMuiIconModule(specifier) {
  return MUI_ICON_PATTERN.test(specifier);
}

export function isEmotionModule(specifier) {
  return EMOTION_PATTERN.test(specifier);
}

export function isLegacyUiModule(specifier) {
  return LEGACY_UI_PATTERN.test(specifier);
}

export { isReservedF1Library };

export function packageName(specifier) {
  return specifier.split("/").slice(0, specifier.startsWith("@") ? 2 : 1).join("/");
}

export function discoverBrowserPackages(root) {
  const all = workspaces(root);
  const result = new Map();
  for (const [name, pkg] of all) {
    if (Object.hasOwn(BROWSER_LAYERS, pkg.layer)) {
      result.set(name, { name, ...pkg });
    }
  }
  return result;
}

export function packagesByLayer(root, layers) {
  const wanted = new Set(Array.isArray(layers) ? layers : [layers]);
  return [...discoverBrowserPackages(root).values()].filter((pkg) => wanted.has(pkg.layer));
}

export function listPackageSourceFiles(root, dir, { includeTests = false } = {}) {
  const srcDir = join(root, dir, "src");
  if (!existsSync(srcDir)) { return []; }
  const excludes = includeTests ? ["**/node_modules/**"] : [...TEST_PATTERNS, "**/node_modules/**"];
  return ts.sys
    .readDirectory(srcDir, SOURCE_EXTENSIONS, excludes)
    .filter((file) => !file.endsWith(".d.ts"))
    .sort();
}

export function listDirectorySourceFiles(root, dir, { includeTests = false } = {}) {
  const targetDir = join(root, dir);
  if (!existsSync(targetDir)) { return []; }
  const excludes = includeTests
    ? ["**/node_modules/**", "**/dist/**", "**/build/**"]
    : [...TEST_PATTERNS, "**/node_modules/**", "**/dist/**", "**/build/**"];
  return ts.sys
    .readDirectory(targetDir, SOURCE_EXTENSIONS, excludes)
    .filter((file) => !file.endsWith(".d.ts"))
    .sort();
}

export function parseTsConfig(tsconfigPath) {
  if (!existsSync(tsconfigPath)) { return undefined; }
  return ts.getParsedCommandLineOfConfigFile(tsconfigPath, {}, {
    ...ts.sys,
    readDirectory: () => [],
    onUnRecoverableConfigFileDiagnostic: ({ messageText }) => {
      throw new Error(tsconfigPath + ": " + ts.flattenDiagnosticMessageText(messageText, "\n"));
    }
  });
}

export function createModuleResolver(root, dir) {
  const parsed = parseTsConfig(join(root, dir, "tsconfig.json"));
  const options = { ...(parsed?.options ?? {}) };
  options.moduleResolution = ts.ModuleResolutionKind.Bundler;
  options.customConditions = ["nodetool-dev", "browser"];
  const cache = ts.createModuleResolutionCache(root, (p) => p, options);
  const lookup = (source, specifier) => {
    const result = ts.resolveModuleName(specifier, source, options, ts.sys, cache).resolvedModule;
    if (result && !result.isExternalLibraryImport) {
      return fromRoot(root, result.resolvedFileName);
    }
    if (specifier.startsWith(".")) {
      return fromRoot(root, resolve(dirname(source), specifier));
    }
    return specifier;
  };
  return { lookup, options, mapped: !!(options.baseUrl || options.paths || options.rootDirs) };
}

function scriptKindFor(filePath) {
  switch (extname(filePath).toLowerCase()) {
    case ".tsx": return ts.ScriptKind.TSX;
    case ".jsx": return ts.ScriptKind.JSX;
    case ".js":
    case ".mjs":
    case ".cjs": return ts.ScriptKind.JS;
    default: return ts.ScriptKind.TS;
  }
}

export function parseSourceFile(filePath, text = readFileSync(filePath, "utf8")) {
  return ts.createSourceFile(filePath, text, ts.ScriptTarget.Latest, true, scriptKindFor(filePath));
}

/**
 * Apply UTF-16 code-unit offset edits in descending order.
 * Fails closed on out-of-bounds or overlapping ranges.
 */
export function applyTextEdits(text, edits) {
  if (!edits.length) { return text; }
  const sorted = [...edits].sort((a, b) => b.start - a.start || b.end - a.end);
  for (let i = 0; i < sorted.length; i++) {
    const edit = sorted[i];
    if (!Number.isInteger(edit.start) || !Number.isInteger(edit.end) ||
        edit.start < 0 || edit.end < edit.start || edit.end > text.length) {
      throw new Error(`Invalid edit range [${edit.start}, ${edit.end}] for length ${text.length}`);
    }
    if (i > 0 && edit.end > sorted[i - 1].start) {
      throw new Error(
        `Overlapping edit ranges [${edit.start}, ${edit.end}] and [${sorted[i - 1].start}, ${sorted[i - 1].end}]`
      );
    }
  }
  let out = text;
  for (const { start, end, replacement } of sorted) {
    out = out.slice(0, start) + replacement + out.slice(end);
  }
  return out;
}

export function detectEmotionPragmas(sf, text = sf.text) {
  const ranges = [];
  const seen = new Set();
  const scanComment = (pos, end) => {
    const key = `${pos}:${end}`;
    if (seen.has(key)) { return; }
    seen.add(key);
    const slice = text.slice(pos, end);
    EMOTION_PRAGMA_PATTERN.lastIndex = 0;
    if (EMOTION_PRAGMA_PATTERN.test(slice)) {
      ranges.push({ start: pos, end, raw: slice });
    }
  };
  const visitLeading = (pos) => {
    const leading = ts.getLeadingCommentRanges(text, pos) ?? [];
    for (const range of leading) { scanComment(range.pos, range.end); }
  };
  visitLeading(0);
  if (sf.statements.length > 0) {
    visitLeading(sf.statements[0].pos);
  }
  return ranges;
}

function importBindingsOf(node) {
  const clause = node.importClause;
  if (!clause) { return []; }
  const bindings = [];
  const clauseTypeOnly = Boolean(clause.isTypeOnly);
  if (clause.name) {
    bindings.push({
      kind: "default",
      imported: "default",
      local: clause.name.text,
      isTypeOnly: clauseTypeOnly,
      node: clause.name
    });
  }
  const named = clause.namedBindings;
  if (named) {
    if (ts.isNamespaceImport(named)) {
      bindings.push({
        kind: "namespace",
        imported: "*",
        local: named.name.text,
        isTypeOnly: clauseTypeOnly,
        node: named
      });
    } else if (ts.isNamedImports(named)) {
      for (const el of named.elements) {
        bindings.push({
          kind: "named",
          imported: (el.propertyName ?? el.name).text,
          local: el.name.text,
          isTypeOnly: clauseTypeOnly || Boolean(el.isTypeOnly),
          node: el
        });
      }
    }
  }
  return bindings;
}

function exportBindingsOf(node) {
  const clause = node.exportClause;
  const typeOnly = Boolean(node.isTypeOnly);
  if (!clause) {
    return [{ kind: "namespace", imported: "*", local: "*", isTypeOnly: typeOnly, node }];
  }
  if (ts.isNamespaceExport(clause)) {
    return [{ kind: "namespace", imported: "*", local: clause.name.text, isTypeOnly: typeOnly, node: clause }];
  }
  return clause.elements.map((el) => ({
    kind: "named",
    imported: (el.propertyName ?? el.name).text,
    local: el.name.text,
    isTypeOnly: typeOnly || Boolean(el.isTypeOnly),
    node: el
  }));
}

export function collectModuleDependencies(sf, { includeMocks = true } = {}) {
  const deps = [];
  function visit(node) {
    if (ts.isImportDeclaration(node) && ts.isStringLiteralLike(node.moduleSpecifier)) {
      deps.push({
        specifier: node.moduleSpecifier.text,
        kind: "import",
        isTypeOnly: Boolean(node.importClause?.isTypeOnly),
        node,
        bindings: importBindingsOf(node)
      });
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteralLike(node.moduleSpecifier)) {
      deps.push({
        specifier: node.moduleSpecifier.text,
        kind: "export",
        isTypeOnly: Boolean(node.isTypeOnly),
        node,
        bindings: exportBindingsOf(node)
      });
    } else if (ts.isImportEqualsDeclaration(node) &&
        ts.isExternalModuleReference(node.moduleReference) &&
        ts.isStringLiteralLike(node.moduleReference.expression)) {
      deps.push({
        specifier: node.moduleReference.expression.text,
        kind: "import-equals",
        isTypeOnly: Boolean(node.isTypeOnly),
        node,
        bindings: [{
          kind: "namespace",
          imported: "*",
          local: node.name.text,
          isTypeOnly: Boolean(node.isTypeOnly),
          node: node.name
        }]
      });
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) &&
        ts.isStringLiteralLike(node.argument.literal)) {
      const qualifier = node.qualifier ? node.qualifier.getText(sf) : "*";
      deps.push({
        specifier: node.argument.literal.text,
        kind: "type-query",
        isTypeOnly: true,
        node,
        bindings: [{
          kind: qualifier === "*" ? "namespace" : "named",
          imported: qualifier,
          local: qualifier,
          isTypeOnly: true,
          node
        }]
      });
    } else if (ts.isCallExpression(node)) {
      const expr = node.expression;
      const firstArg = unwrapExpr(node.arguments[0]);
      if (expr.kind === ts.SyntaxKind.ImportKeyword && firstArg && ts.isStringLiteralLike(firstArg)) {
        deps.push({
          specifier: firstArg.text,
          kind: "dynamic-import",
          isTypeOnly: false,
          node,
          bindings: []
        });
      } else if (ts.isIdentifier(expr) && expr.text === "require" && firstArg && ts.isStringLiteralLike(firstArg)) {
        deps.push({
          specifier: firstArg.text,
          kind: "require",
          isTypeOnly: false,
          node,
          bindings: []
        });
      } else if (includeMocks && ts.isPropertyAccessExpression(expr) &&
          ts.isIdentifier(expr.expression) &&
          (expr.expression.text === "jest" || expr.expression.text === "vi") &&
          MOCK_METHODS.has(expr.name.text) &&
          firstArg && ts.isStringLiteralLike(firstArg)) {
        deps.push({
          specifier: firstArg.text,
          kind: "mock",
          isTypeOnly: false,
          node,
          bindings: []
        });
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(sf);
  return deps;
}

export function readMuiReexportSymbols(root) {
  const candidates = [
    join(root, "packages/ui-mui-compat/src/muiReexports.ts"),
    join(root, "packages/ui/src/ui_primitives/muiReexports.ts")
  ];
  const file = candidates.find((candidate) => existsSync(candidate));
  const symbols = new Set();
  if (!file) { return symbols; }
  const sf = parseSourceFile(file);
  for (const dep of collectModuleDependencies(sf, { includeMocks: false })) {
    if (dep.kind !== "export") { continue; }
    for (const binding of dep.bindings) {
      if (binding.local !== "*") { symbols.add(binding.local); }
    }
  }
  return symbols;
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

function isStaticSxValue(node) {
  const expr = unwrapExpr(node);
  if (!expr) { return true; }
  if (ts.isStringLiteralLike(expr) || ts.isNumericLiteral(expr) ||
      expr.kind === ts.SyntaxKind.TrueKeyword ||
      expr.kind === ts.SyntaxKind.FalseKeyword ||
      expr.kind === ts.SyntaxKind.NullKeyword ||
      expr.kind === ts.SyntaxKind.UndefinedKeyword) {
    return true;
  }
  if (ts.isPrefixUnaryExpression(expr) &&
      (expr.operator === ts.SyntaxKind.MinusToken || expr.operator === ts.SyntaxKind.PlusToken) &&
      ts.isNumericLiteral(expr.operand)) {
    return true;
  }
  if (ts.isPropertyAccessExpression(expr)) {
    // Allow token member reads like SPACING.md, GAP.tight, FONT_WEIGHT.medium, theme-free constants
    let base = expr.expression;
    while (ts.isPropertyAccessExpression(base)) { base = base.expression; }
    return ts.isIdentifier(base) && /^[A-Z][A-Z0-9_]*$/.test(base.text);
  }
  if (ts.isObjectLiteralExpression(expr)) {
    for (const prop of expr.properties) {
      if (!ts.isPropertyAssignment(prop)) { return false; }
      if (ts.isComputedPropertyName(prop.name)) { return false; }
      if (!isStaticSxValue(prop.initializer)) { return false; }
    }
    return true;
  }
  return false;
}

/**
 * Recursively classify an `sx={...}` JSX expression as static literal vs dynamic.
 */
export function classifySxExpression(node) {
  const expr = unwrapExpr(node);
  const details = {
    kind: "dynamic",
    hasCallback: false,
    hasArray: false,
    hasSpread: false,
    hasConditional: false,
    hasMuiSelector: false,
    isForwarded: false
  };
  if (!expr) { return details; }
  const scan = (current) => {
    if (ts.isArrowFunction(current) || ts.isFunctionExpression(current)) {
      details.hasCallback = true;
    } else if (ts.isArrayLiteralExpression(current)) {
      details.hasArray = true;
    } else if (ts.isSpreadAssignment(current) || ts.isSpreadElement(current)) {
      details.hasSpread = true;
    } else if (ts.isConditionalExpression(current)) {
      details.hasConditional = true;
    } else if (ts.isStringLiteralLike(current) && /\.Mui[A-Za-z0-9_-]*/.test(current.text)) {
      details.hasMuiSelector = true;
    }
    ts.forEachChild(current, scan);
  };
  scan(expr);
  if (ts.isObjectLiteralExpression(expr)) {
    details.kind = isStaticSxValue(expr) ? "static" : "dynamic";
  } else if (ts.isIdentifier(expr) || ts.isPropertyAccessExpression(expr)) {
    details.isForwarded = true;
    details.kind = "dynamic";
  }
  return details;
}

function isStaticLiteralCssValue(node) {
  const expr = unwrapExpr(node);
  if (!expr) { return false; }
  if (ts.isStringLiteralLike(expr) || ts.isNumericLiteral(expr)) { return true; }
  if (ts.isPrefixUnaryExpression(expr) &&
      (expr.operator === ts.SyntaxKind.MinusToken || expr.operator === ts.SyntaxKind.PlusToken) &&
      ts.isNumericLiteral(expr.operand)) {
    return true;
  }
  return false;
}

function propertyNameLiteral(name) {
  if (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) { return name.text; }
  return undefined;
}

/**
 * Returns true if a JSX `style={{ ... }}` object literal contains static literal
 * non-`--nt-*` CSS declarations (as opposed to purely dynamic runtime
 * geometry/transforms or `--nt-*` custom properties).
 */
export function isStaticInlineStyleLiteral(node, resolveLocal, seen = new Set()) {
  const expr = unwrapExpr(node);
  if (!expr) { return false; }
  if (ts.isIdentifier(expr) && resolveLocal) {
    if (seen.has(expr.text)) { return false; }
    const init = resolveLocal(expr.text);
    if (!init) { return false; }
    const next = new Set(seen);
    next.add(expr.text);
    return isStaticInlineStyleLiteral(init, resolveLocal, next);
  }
  if (!ts.isObjectLiteralExpression(expr) || expr.properties.length === 0) {
    return false;
  }
  for (const prop of expr.properties) {
    if (ts.isSpreadAssignment(prop)) {
      if (isStaticInlineStyleLiteral(prop.expression, resolveLocal, seen)) {
        return true;
      }
      continue;
    }
    if (!ts.isPropertyAssignment(prop)) { continue; }
    const key = propertyNameLiteral(prop.name);
    if (key && key.startsWith("--nt-")) { continue; }
    if (isStaticLiteralCssValue(prop.initializer)) {
      return true;
    }
  }
  return false;
}

function collectReturnExpressions(block, out) {
  function scan(node) {
    if (ts.isReturnStatement(node) && node.expression) {
      out.push(node.expression);
      return;
    }
    if (ts.isFunctionLike(node)) { return; }
    ts.forEachChild(node, scan);
  }
  ts.forEachChild(block, scan);
}

function countSlotPropsSx(node, resolveLocal, seen = new Set(), findings = null) {
  let count = 0;
  function walk(raw, visited) {
    const expr = unwrapExpr(raw);
    if (!expr) { return; }
    if (ts.isObjectLiteralExpression(expr)) {
      for (const prop of expr.properties) {
        if (ts.isPropertyAssignment(prop)) {
          const key = propertyNameLiteral(prop.name);
          if (key === "sx" || (key && /[A-Za-z0-9]Sx$/.test(key))) {
            count++;
            findings?.push({
              category: "sxDynamic",
              start: prop.getStart(),
              end: prop.getEnd(),
              message: `Dynamic slotProps "${key}" is disallowed in clean editor files.`
            });
          } else {
            walk(prop.initializer, visited);
          }
        } else if (ts.isShorthandPropertyAssignment(prop)) {
          const key = prop.name.text;
          if (key === "sx" || /[A-Za-z0-9]Sx$/.test(key)) {
            count++;
            findings?.push({
              category: "sxDynamic",
              start: prop.getStart(),
              end: prop.getEnd(),
              message: `Dynamic slotProps "${key}" is disallowed in clean editor files.`
            });
          } else {
            walk(prop.name, visited);
          }
        } else if (ts.isSpreadAssignment(prop)) {
          walk(prop.expression, visited);
        } else if (ts.isMethodDeclaration(prop) && prop.body) {
          const returns = [];
          collectReturnExpressions(prop.body, returns);
          for (const ret of returns) { walk(ret, visited); }
        }
      }
    } else if (ts.isArrowFunction(expr) || ts.isFunctionExpression(expr) || ts.isFunctionDeclaration(expr)) {
      if (expr.body && ts.isBlock(expr.body)) {
        const returns = [];
        collectReturnExpressions(expr.body, returns);
        for (const ret of returns) { walk(ret, visited); }
      } else if (expr.body) {
        walk(expr.body, visited);
      }
    } else if (ts.isConditionalExpression(expr)) {
      walk(expr.whenTrue, visited);
      walk(expr.whenFalse, visited);
    } else if (ts.isBinaryExpression(expr) && (
      expr.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
      expr.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken ||
      expr.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
      expr.operatorToken.kind === ts.SyntaxKind.CommaToken
    )) {
      walk(expr.left, visited);
      walk(expr.right, visited);
    } else if (ts.isIdentifier(expr) && resolveLocal && !visited.has(expr.text)) {
      const init = resolveLocal(expr.text);
      if (init) {
        const next = new Set(visited);
        next.add(expr.text);
        walk(init, next);
      }
    }
  }
  walk(node, seen);
  return count;
}

function collectMuiSelectorsInFile(sf, findings = null) {
  let count = 0;
  function visit(node) {
    if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) ||
        ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
      MUI_CLASS_PATTERN.lastIndex = 0;
      const matches = node.text.match(MUI_CLASS_PATTERN);
      if (matches) {
        count += matches.length;
        if (findings) {
          findings.push({
            category: "muiClassSelectors",
            start: node.getStart(sf),
            end: node.getEnd(),
            message: `MUI class selector (${matches[0]}) is disallowed in clean editor files.`
          });
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(sf);
  return count;
}

function bindingWeight(dep) {
  if (dep.bindings.length > 0) { return dep.bindings.length; }
  return 1;
}

function buildLocalConstMap(sf) {
  const counts = new Map();
  const inits = new Map();
  function scan(node) {
    if (ts.isVariableDeclarationList(node) && (node.flags & ts.NodeFlags.Const)) {
      for (const decl of node.declarations) {
        if (ts.isIdentifier(decl.name) && decl.initializer) {
          const name = decl.name.text;
          counts.set(name, (counts.get(name) ?? 0) + 1);
          inits.set(name, decl.initializer);
        }
      }
    } else if (ts.isFunctionDeclaration(node) && node.name && node.body) {
      const name = node.name.text;
      counts.set(name, (counts.get(name) ?? 0) + 1);
      inits.set(name, node);
    }
    ts.forEachChild(node, scan);
  }
  scan(sf);
  return (name) => (counts.get(name) === 1 ? inits.get(name) : undefined);
}

export function inspectFileDecoupling(filePath, { text, muiReexportSymbols = new Set() } = {}) {
  const source = text ?? readFileSync(filePath, "utf8");
  const sf = parseSourceFile(filePath, source);
  const dependencies = collectModuleDependencies(sf, { includeMocks: false });
  const pragmas = detectEmotionPragmas(sf, source);
  const resolveLocal = buildLocalConstMap(sf);

  const importedIconLocals = new Set();
  const portalLocals = new Set(["createPortal"]);
  const reactDomNamespaces = new Set();
  const uiNamespaceLocals = new Set();
  const findings = [];

  for (const pragma of pragmas) {
    findings.push({
      category: "emotionPragmas",
      start: pragma.start,
      end: pragma.end,
      message: "Emotion @jsxImportSource pragma is disallowed in clean editor files."
    });
  }

  const metrics = {
    muiCoreBindings: 0,
    muiIconBindings: 0,
    emotionImports: 0,
    emotionPragmas: pragmas.length,
    sxDynamic: 0,
    sxStatic: 0,
    muiClassSelectors: collectMuiSelectorsInFile(sf, findings),
    muiSlotProps: 0,
    rawBarrelImports: 0,
    staticInlineStyles: 0,
    rawPortals: 0,
    legacyUiImports: 0,
    reservedF1Imports: 0
  };

  for (const dep of dependencies) {
    const spec = dep.specifier;
    const start = dep.node.getStart(sf);
    const end = dep.node.getEnd();
    if (isMuiCoreModule(spec)) {
      metrics.muiCoreBindings += bindingWeight(dep);
      findings.push({
        category: "muiCoreBindings",
        specifier: spec,
        start,
        end,
        message: `Direct @mui/* import "${spec}" is disallowed in clean editor files.`
      });
    } else if (isMuiIconModule(spec)) {
      metrics.muiIconBindings += bindingWeight(dep);
      findings.push({
        category: "muiIconBindings",
        specifier: spec,
        start,
        end,
        message: `Direct @mui/icons-material import "${spec}" is disallowed in clean editor files.`
      });
      for (const b of dep.bindings) {
        if (!b.isTypeOnly && b.local !== "*") { importedIconLocals.add(b.local); }
      }
    } else if (isEmotionModule(spec)) {
      metrics.emotionImports += bindingWeight(dep);
      findings.push({
        category: "emotionImports",
        specifier: spec,
        start,
        end,
        message: `Direct @emotion/* import "${spec}" is disallowed in clean editor files.`
      });
    } else if (isLegacyUiModule(spec)) {
      metrics.legacyUiImports += bindingWeight(dep);
    } else if (isReservedF1Library(spec)) {
      metrics.reservedF1Imports += bindingWeight(dep);
      findings.push({
        category: "reservedF1Imports",
        specifier: spec,
        start,
        end,
        message: `F1-only library "${spec}" cannot be imported outside @nodetool-ai/ui.`
      });
    } else if (REACT_DOM_PATTERN.test(spec)) {
      for (const b of dep.bindings) {
        if (b.isTypeOnly) { continue; }
        if (b.kind === "named" && b.imported === "createPortal") {
          portalLocals.add(b.local);
        } else if (b.kind === "namespace" || b.kind === "default") {
          reactDomNamespaces.add(b.local);
        }
      }
    } else if ((spec === "@nodetool-ai/ui" || spec === "@nodetool-ai/ui/ui_primitives") &&
        muiReexportSymbols.size > 0) {
      for (const b of dep.bindings) {
        if (b.kind === "namespace" && b.local !== "*") {
          uiNamespaceLocals.add(b.local);
        } else if (muiReexportSymbols.has(b.imported)) {
          metrics.rawBarrelImports++;
        }
      }
    }
  }

  // Track simple local aliases of createPortal (e.g. `const mount = ReactDOM.createPortal`
  // or `const { createPortal: mount } = ReactDOM` or `const mount = createPortal`).
  function collectPortalAliases(node) {
    if (ts.isVariableDeclaration(node) && node.initializer) {
      const init = unwrapExpr(node.initializer);
      if (ts.isIdentifier(node.name) && init) {
        if (ts.isIdentifier(init) && portalLocals.has(init.text)) {
          portalLocals.add(node.name.text);
        } else if (ts.isPropertyAccessExpression(init) && init.name.text === "createPortal") {
          portalLocals.add(node.name.text);
        } else if (ts.isElementAccessExpression(init) &&
            ts.isStringLiteralLike(init.argumentExpression) &&
            init.argumentExpression.text === "createPortal") {
          portalLocals.add(node.name.text);
        }
      } else if (ts.isObjectBindingPattern(node.name) && init &&
          ts.isIdentifier(init) && reactDomNamespaces.has(init.text)) {
        for (const el of node.name.elements) {
          const prop = el.propertyName
            ? propertyNameLiteral(el.propertyName)
            : (ts.isIdentifier(el.name) ? el.name.text : undefined);
          if (prop === "createPortal" && ts.isIdentifier(el.name)) {
            portalLocals.add(el.name.text);
          }
        }
      }
    }
    ts.forEachChild(node, collectPortalAliases);
  }
  collectPortalAliases(sf);

  function inspectJsxProp(attrName, initExpr, propNode, isImportedIcon) {
    if (attrName === "sx") {
      const classified = classifySxExpression(initExpr);
      if (classified.kind === "static") {
        metrics.sxStatic++;
      } else {
        metrics.sxDynamic++;
        findings.push({
          category: "sxDynamic",
          start: propNode.getStart(sf),
          end: propNode.getEnd(),
          message: "Dynamic sx prop is disallowed in clean editor files."
        });
      }
      if (isImportedIcon) {
        metrics.muiSlotProps++;
      }
    } else if (/[A-Za-z0-9]Sx$/.test(attrName)) {
      metrics.sxDynamic++;
      metrics.muiSlotProps++;
      findings.push({
        category: "sxDynamic",
        start: propNode.getStart(sf),
        end: propNode.getEnd(),
        message: `Dynamic "${attrName}" prop is disallowed in clean editor files.`
      });
    } else if (MUI_SLOT_PROP_NAMES.has(attrName)) {
      metrics.muiSlotProps++;
      if (attrName === "slotProps" || attrName === "componentsProps") {
        metrics.sxDynamic += countSlotPropsSx(initExpr, resolveLocal, new Set(), findings);
      }
    } else if (attrName === "style" && initExpr && isStaticInlineStyleLiteral(initExpr, resolveLocal)) {
      metrics.staticInlineStyles++;
      findings.push({
        category: "staticInlineStyles",
        start: propNode.getStart(sf),
        end: propNode.getEnd(),
        message: "Static inline style literal is disallowed in clean editor files (use @layer nt.editors CSS or --nt-* variables)."
      });
    }
  }

  function inspectSpreadExpression(rawExpr, isImportedIcon, seen = new Set()) {
    const expr = unwrapExpr(rawExpr);
    if (!expr) { return; }
    if (ts.isObjectLiteralExpression(expr)) {
      for (const prop of expr.properties) {
        if (ts.isPropertyAssignment(prop)) {
          const key = propertyNameLiteral(prop.name);
          if (key) { inspectJsxProp(key, prop.initializer, prop, isImportedIcon); }
        } else if (ts.isShorthandPropertyAssignment(prop)) {
          inspectJsxProp(prop.name.text, prop.name, prop, isImportedIcon);
        } else if (ts.isSpreadAssignment(prop)) {
          inspectSpreadExpression(prop.expression, isImportedIcon, seen);
        }
      }
    } else if (ts.isConditionalExpression(expr)) {
      inspectSpreadExpression(expr.whenTrue, isImportedIcon, seen);
      inspectSpreadExpression(expr.whenFalse, isImportedIcon, seen);
    } else if (ts.isBinaryExpression(expr) && (
      expr.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
      expr.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken ||
      expr.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
      expr.operatorToken.kind === ts.SyntaxKind.CommaToken
    )) {
      inspectSpreadExpression(expr.left, isImportedIcon, seen);
      inspectSpreadExpression(expr.right, isImportedIcon, seen);
    } else if (ts.isIdentifier(expr) && !seen.has(expr.text)) {
      const init = resolveLocal(expr.text);
      if (init) {
        const next = new Set(seen);
        next.add(expr.text);
        inspectSpreadExpression(init, isImportedIcon, next);
      }
    }
  }

  function visit(node) {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tagName = ts.isIdentifier(node.tagName) ? node.tagName.text : undefined;
      const isImportedIcon = Boolean(tagName && importedIconLocals.has(tagName));
      for (const attr of node.attributes.properties) {
        if (ts.isJsxAttribute(attr)) {
          const attrName = attr.name.getText(sf);
          const initExpr = attr.initializer && ts.isJsxExpression(attr.initializer)
            ? attr.initializer.expression
            : undefined;
          inspectJsxProp(attrName, initExpr, attr, isImportedIcon);
        } else if (ts.isJsxSpreadAttribute(attr)) {
          inspectSpreadExpression(attr.expression, isImportedIcon);
        }
      }
    } else if (ts.isCallExpression(node)) {
      const callee = unwrapExpr(node.expression);
      if (callee && ts.isIdentifier(callee) && portalLocals.has(callee.text)) {
        metrics.rawPortals++;
      } else if (callee && ts.isPropertyAccessExpression(callee) && callee.name.text === "createPortal") {
        metrics.rawPortals++;
      } else if (callee && ts.isElementAccessExpression(callee) &&
          ts.isStringLiteralLike(callee.argumentExpression) &&
          callee.argumentExpression.text === "createPortal") {
        metrics.rawPortals++;
      }
    } else if (uiNamespaceLocals.size > 0 && muiReexportSymbols.size > 0) {
      if (ts.isPropertyAccessExpression(node) &&
          !ts.isJsxClosingElement(node.parent) &&
          ts.isIdentifier(node.expression) &&
          uiNamespaceLocals.has(node.expression.text) &&
          muiReexportSymbols.has(node.name.text)) {
        metrics.rawBarrelImports++;
      } else if (ts.isElementAccessExpression(node) &&
          ts.isIdentifier(node.expression) &&
          uiNamespaceLocals.has(node.expression.text) &&
          ts.isStringLiteralLike(node.argumentExpression) &&
          muiReexportSymbols.has(node.argumentExpression.text)) {
        metrics.rawBarrelImports++;
      } else if (ts.isQualifiedName(node) &&
          ts.isIdentifier(node.left) &&
          uiNamespaceLocals.has(node.left.text) &&
          muiReexportSymbols.has(node.right.text)) {
        metrics.rawBarrelImports++;
      } else if (ts.isVariableDeclaration(node) &&
          ts.isObjectBindingPattern(node.name) &&
          node.initializer) {
        const init = unwrapExpr(node.initializer);
        if (init && ts.isIdentifier(init) && uiNamespaceLocals.has(init.text)) {
          for (const el of node.name.elements) {
            const prop = el.propertyName
              ? propertyNameLiteral(el.propertyName)
              : (ts.isIdentifier(el.name) ? el.name.text : undefined);
            if (prop && muiReexportSymbols.has(prop)) {
              metrics.rawBarrelImports++;
            }
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(sf);

  return { sf, metrics, dependencies, pragmas, findings };
}

/**
 * Resolve the actual exported symbol names of a workspace package's entry point
 * (e.g. `@nodetool-ai/ui`, `@nodetool-ai/ui/legacy`, `@nodetool-ai/ui/icons`).
 */
export function getPackageEntryExports(root, packageDir, subpath = ".") {
  const pkgJsonPath = join(root, packageDir, "package.json");
  if (!existsSync(pkgJsonPath)) { return new Set(); }
  const manifest = JSON.parse(readFileSync(pkgJsonPath, "utf8"));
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
  if (!entryRel || entryRel.includes("*")) { return new Set(); }
  const entryAbs = resolve(root, packageDir, entryRel);
  if (!existsSync(entryAbs)) { return new Set(); }
  const parsed = parseTsConfig(join(root, packageDir, "tsconfig.json"));
  const options = {
    ...(parsed?.options ?? {}),
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    customConditions: ["nodetool-dev", "browser"],
    noEmit: true,
    skipLibCheck: true
  };
  const program = ts.createProgram([entryAbs], options);
  const checker = program.getTypeChecker();
  const sf = program.getSourceFile(entryAbs);
  if (!sf) { return new Set(); }
  const sym = checker.getSymbolAtLocation(sf);
  if (!sym) { return new Set(); }
  return new Set(checker.getExportsOfModule(sym).map((entry) => entry.getName()));
}
