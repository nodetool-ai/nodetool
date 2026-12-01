/**
 * Type-check a graph program against the `@nodetool-ai/sandbox-dsl`
 * declarations before it runs.
 *
 * The DSL pack ships one generated function per node type, and since the pack
 * gained declarations (`types/` in the pack) each function says which inputs
 * it takes, which are required, and what each output carries. The guest runs
 * plain JavaScript with no checker, so a missing image, a misspelled input or
 * a text output wired into an image input used to surface as a validation
 * issue at best, and as a failed run at worst. This module runs the
 * TypeScript checker on the host and returns compiler errors with the
 * program's own line and column.
 *
 * The program is checked as JavaScript (`checkJs`), not as TypeScript: an
 * action is untyped code that also calls `nodetool.*`, builds plain objects
 * and returns at the top level, and the TypeScript rules for those would
 * report problems that are not problems. Only errors on calls into the DSL
 * declarations are kept — a node function, `node.output(slot)`, `workflow()`
 * and the other builders. Imported names are left to the check that reads
 * the module source the catalog serves. Anything else the
 * checker says about the program is not this module's business.
 *
 * TypeScript and the declarations are optional at run time. A host without
 * the `typescript` package, or a pack without `types/`, skips the check and
 * says so in the result.
 *
 * The errors are warnings for now. `execute_code` runs the action anyway and
 * puts them in the observation's `typeWarnings`. `validate_workflow({code})`
 * reports them as `type_error` warnings. Making them blocking waits on how
 * often they are right in practice.
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { join, posix, relative, sep } from "node:path";
import { listPackageDirs, shippedPackSearchPaths } from "@nodetool-ai/node-sdk";
import type * as TS from "typescript";
import { GRAPH_DSL_PACKAGE } from "./graph-dsl-package.js";

/** One compiler error, in the program's own coordinates (1-based). */
export interface DslTypeDiagnostic {
  line: number;
  column: number;
  /** The TypeScript error code, e.g. 2741 for a missing required property. */
  code: number;
  message: string;
}

export type DslTypecheckResult =
  | { status: "ok" }
  | { status: "errors"; diagnostics: DslTypeDiagnostic[] }
  /** The check did not run; the program was neither passed nor failed. */
  | { status: "skipped"; reason: string };

export interface DslTypecheckOptions {
  /**
   * Declaration files keyed by their path relative to the pack's `types/`
   * directory (`index.d.ts`, `generated/nodetool.image.d.ts`). Defaults to the
   * declarations of the shipped pack. Tests pass their own.
   */
  declarations?: ReadonlyMap<string, string>;
}

/** Whether a program imports the DSL pack, root or any namespace module. */
export function importsGraphDsl(specifiers: Iterable<string>): boolean {
  for (const specifier of specifiers) {
    if (
      specifier === GRAPH_DSL_PACKAGE ||
      specifier.startsWith(`${GRAPH_DSL_PACKAGE}/`)
    ) {
      return true;
    }
  }
  return false;
}

/** How many diagnostics a report keeps; the first ones are the useful ones. */
const MAX_DIAGNOSTICS = 20;
/** Longest message kept; TypeScript prints whole object types in some. */
const MAX_MESSAGE_LENGTH = 600;

const ACTION_FILE = "/action.js";
const TYPES_ROOT = "/sandbox-dsl/";
const GUEST_GLOBALS_FILE = "/guest-globals.d.ts";

/**
 * The guest prelude's globals. They are untyped here: only DSL calls are
 * checked, and an `any` keeps a `nodetool.*` result from being reported where
 * it feeds one.
 */
const GUEST_GLOBALS = `declare const nodetool: any;
declare const tools: any;
declare const finish: any;
declare const openWorkflow: any;
declare const console: any;
`;

/**
 * Check a program. Synchronous: the compiler API is, and both CodeAct
 * executors mount an action's modules in a synchronous step.
 */
export function typecheckDslProgram(
  code: string,
  options: DslTypecheckOptions = {}
): DslTypecheckResult {
  const ts = loadTypeScript();
  if (!ts) {
    return {
      status: "skipped",
      reason: "the typescript package is not installed on this host"
    };
  }
  const declarations = options.declarations ?? shippedDeclarations();
  if (!declarations || !declarations.has("index.d.ts")) {
    return {
      status: "skipped",
      reason: `${GRAPH_DSL_PACKAGE} ships no type declarations on this host`
    };
  }
  try {
    return check(ts, code, declarations);
  } catch (error) {
    // A checker crash is a bug in this module, not in the program. Report
    // nothing about the program.
    return {
      status: "skipped",
      reason: `the type checker failed: ${error instanceof Error ? error.message : String(error)}`
    };
  }
}

/**
 * The warning an action or a validation shows the model: every error with
 * its line and column, then what to do.
 */
export function formatDslTypeErrors(
  diagnostics: readonly DslTypeDiagnostic[]
): string {
  const lines = diagnostics.map(
    (diagnostic) =>
      `line ${diagnostic.line}:${diagnostic.column} ${diagnostic.message} (TS${diagnostic.code})`
  );
  return (
    `The graph program does not type-check against ${GRAPH_DSL_PACKAGE}:\n` +
    `${lines.join("\n")}\n` +
    "Each node function takes that node's real inputs: a required input " +
    "needs a value or a wired output, and a wired output must carry the type " +
    "the input takes. Fix these before you save or run the graph."
  );
}

// ---------------------------------------------------------------------------
// TypeScript and declaration loading
// ---------------------------------------------------------------------------

let typescript: typeof TS | null | undefined;

function loadTypeScript(): typeof TS | null {
  if (typescript !== undefined) return typescript;
  try {
    const require = createRequire(import.meta.url);
    typescript = require("typescript") as typeof TS;
  } catch {
    typescript = null;
  }
  return typescript;
}

let shipped: ReadonlyMap<string, string> | null | undefined;

/** The shipped pack's `types/` tree, read once per process. */
function shippedDeclarations(): ReadonlyMap<string, string> | null {
  if (shipped !== undefined) return shipped;
  shipped = null;
  for (const root of shippedPackSearchPaths()) {
    for (const packDir of listPackageDirs(root)) {
      const manifest = join(packDir, "package.json");
      if (!existsSync(manifest)) continue;
      let name: unknown;
      try {
        name = (JSON.parse(readFileSync(manifest, "utf8")) as { name?: unknown })
          .name;
      } catch {
        continue;
      }
      if (name !== GRAPH_DSL_PACKAGE) continue;
      const typesDir = join(packDir, "types");
      if (!existsSync(typesDir)) return shipped;
      shipped = readDeclarationTree(typesDir);
      return shipped;
    }
  }
  return shipped;
}

/** Every `.d.ts` under `dir`, keyed by its `/`-separated relative path. */
export function readDeclarationTree(dir: string): Map<string, string> {
  const files = new Map<string, string>();
  const walk = (current: string): void => {
    for (const entry of readdirSync(current)) {
      const path = join(current, entry);
      if (statSync(path).isDirectory()) {
        walk(path);
      } else if (entry.endsWith(".d.ts")) {
        files.set(relative(dir, path).split(sep).join("/"), readFileSync(path, "utf8"));
      }
    }
  };
  walk(dir);
  return files;
}

// ---------------------------------------------------------------------------
// The check
// ---------------------------------------------------------------------------

/**
 * Parsed declaration and lib files, reused across checks. Only the action is
 * parsed per call; the declarations are a few hundred kilobytes and parsing
 * them is most of a cold check.
 */
const sourceFileCache = new Map<string, TS.SourceFile>();
let cachedDeclarations: ReadonlyMap<string, string> | undefined;

function compilerOptions(ts: typeof TS): TS.CompilerOptions {
  return {
    allowJs: true,
    checkJs: true,
    noEmit: true,
    strict: false,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    lib: ["lib.es2022.d.ts"],
    types: [],
    skipLibCheck: true,
    noLib: false
  };
}

function check(
  ts: typeof TS,
  code: string,
  declarations: ReadonlyMap<string, string>
): DslTypecheckResult {
  if (cachedDeclarations !== declarations) {
    sourceFileCache.clear();
    cachedDeclarations = declarations;
  }
  const options = compilerOptions(ts);
  const checkedText = withoutTopLevelReturns(ts, code);
  const libDir = posix.dirname(ts.getDefaultLibFilePath(options));

  const readVirtual = (fileName: string): string | undefined => {
    if (fileName === ACTION_FILE) return checkedText;
    if (fileName === GUEST_GLOBALS_FILE) return GUEST_GLOBALS;
    if (fileName.startsWith(TYPES_ROOT)) {
      return declarations.get(fileName.slice(TYPES_ROOT.length));
    }
    if (fileName.startsWith(libDir)) {
      return ts.sys.readFile(fileName);
    }
    return undefined;
  };

  const host: TS.CompilerHost = {
    getSourceFile: (fileName, languageVersion) => {
      if (fileName !== ACTION_FILE) {
        const cached = sourceFileCache.get(fileName);
        if (cached) return cached;
      }
      const text = readVirtual(fileName);
      if (text === undefined) return undefined;
      const sourceFile = ts.createSourceFile(fileName, text, languageVersion, true);
      if (fileName !== ACTION_FILE) sourceFileCache.set(fileName, sourceFile);
      return sourceFile;
    },
    getDefaultLibFileName: (opts) => ts.getDefaultLibFilePath(opts),
    writeFile: () => {},
    getCurrentDirectory: () => "/",
    getCanonicalFileName: (fileName) => fileName,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => "\n",
    fileExists: (fileName) => readVirtual(fileName) !== undefined,
    readFile: readVirtual,
    resolveModuleNameLiterals: (literals, containingFile) =>
      literals.map((literal) => ({
        resolvedModule: resolveDslModule(
          literal.text,
          containingFile,
          declarations
        )
      }))
  };

  const program = ts.createProgram({
    rootNames: [GUEST_GLOBALS_FILE, ACTION_FILE],
    options,
    host
  });
  const action = program.getSourceFile(ACTION_FILE);
  if (!action) return { status: "skipped", reason: "the program did not load" };

  // A program that does not parse is reported by the sandbox, where the
  // position still points at the model's code; checking it here would only
  // add noise about the parts that do.
  if (program.getSyntacticDiagnostics(action).length > 0) {
    return { status: "ok" };
  }

  const checker = program.getTypeChecker();
  const kept: DslTypeDiagnostic[] = [];
  for (const diagnostic of program.getSemanticDiagnostics(action)) {
    if (diagnostic.category !== ts.DiagnosticCategory.Error) continue;
    if (diagnostic.start === undefined) continue;
    let message = ts.flattenDiagnosticMessageText(diagnostic.messageText, " ");
    // A method called on a DSL handle has no DSL callee to resolve, so the
    // callee test cannot claim it. The handle's type names the DSL itself.
    if (
      !HANDLE_MISUSE.test(message) &&
      !isDslDiagnostic(ts, checker, action, diagnostic.start)
    ) {
      continue;
    }
    const { line, character } = action.getLineAndCharacterOfPosition(
      diagnostic.start
    );
    if (message.length > MAX_MESSAGE_LENGTH) {
      message = `${message.slice(0, MAX_MESSAGE_LENGTH)}…`;
    }
    message += hintFor(message);
    kept.push({
      line: line + 1,
      column: character + 1,
      code: diagnostic.code,
      message
    });
    if (kept.length >= MAX_DIAGNOSTICS) break;
  }
  return kept.length > 0
    ? { status: "errors", diagnostics: kept }
    : { status: "ok" };
}

/**
 * A fix for a diagnostic whose compiler wording does not say what to change.
 * `x.output("text").output()` reads to the model as a missing method on a
 * node, when the handle it holds is already the thing to wire.
 */
const HANDLE_MISUSE = /Property 'output' does not exist on type 'OutputHandle</;

function hintFor(message: string): string {
  if (HANDLE_MISUSE.test(message)) {
    return " This value is already an output handle: wire it as it is, without `.output()`.";
  }
  return "";
}

/**
 * The action with each top-level `return` keyword overwritten in place.
 *
 * An action body may `return` at the top level, which is not valid in a
 * module, and the checker does not check the expression of a return it has
 * already rejected — so `return workflow(resize({}))`, the most common last
 * line of a graph program, would pass unchecked. `return expr` becomes
 * `void   expr` and a bare `return` becomes spaces: the same length, so every
 * position the checker reports is still the program's own.
 */
function withoutTopLevelReturns(ts: typeof TS, code: string): string {
  const file = ts.createSourceFile(ACTION_FILE, code, ts.ScriptTarget.ES2022, true);
  const edits: { start: number; expression: boolean }[] = [];
  const visit = (node: TS.Node): void => {
    if (ts.isFunctionLike(node) || ts.isClassLike(node)) return;
    if (ts.isReturnStatement(node)) {
      edits.push({ start: node.getStart(file), expression: node.expression !== undefined });
    }
    node.forEachChild(visit);
  };
  file.forEachChild(visit);
  let text = code;
  for (const edit of edits) {
    const replacement = edit.expression ? "void  " : "      ";
    text = text.slice(0, edit.start) + replacement + text.slice(edit.start + 6);
  }
  return text;
}

/**
 * `@nodetool-ai/sandbox-dsl` is the root, `@nodetool-ai/sandbox-dsl/<ns>` a
 * namespace module, and a relative import inside the declarations resolves
 * in the virtual tree with `.js` read as `.d.ts`. Every other specifier stays
 * unresolved: its bindings are `any`, and the error about it is dropped.
 */
function resolveDslModule(
  specifier: string,
  containingFile: string,
  declarations: ReadonlyMap<string, string>
): TS.ResolvedModuleFull | undefined {
  let relativePath: string | undefined;
  if (specifier === GRAPH_DSL_PACKAGE) {
    relativePath = "index.d.ts";
  } else if (specifier.startsWith(`${GRAPH_DSL_PACKAGE}/`)) {
    relativePath = `generated/${specifier.slice(GRAPH_DSL_PACKAGE.length + 1)}.d.ts`;
  } else if (specifier.startsWith(".") && containingFile.startsWith(TYPES_ROOT)) {
    const base = posix.dirname(containingFile.slice(TYPES_ROOT.length));
    relativePath = posix.join(base, specifier).replace(/\.js$/, ".d.ts");
  }
  if (relativePath === undefined || !declarations.has(relativePath)) {
    return undefined;
  }
  return {
    resolvedFileName: `${TYPES_ROOT}${relativePath}`,
    extension: ".d.ts",
    isExternalLibraryImport: false
  };
}

/**
 * Whether an error belongs to a DSL call: the innermost call around it
 * invokes something declared in the DSL declarations.
 */
function isDslDiagnostic(
  ts: typeof TS,
  checker: TS.TypeChecker,
  file: TS.SourceFile,
  position: number
): boolean {
  let node: TS.Node | undefined = innermostNodeAt(ts, file, position);
  while (node && node !== file) {
    // Imported names are checked against the module source the catalog
    // actually serves (`unknownPackExports` in sandbox-packages.ts), which
    // names the near miss. The declarations could lag a pack installed
    // separately, so they do not get a say here.
    if (ts.isImportDeclaration(node)) return false;
    if (ts.isCallExpression(node) || ts.isTaggedTemplateExpression(node)) {
      return calleeIsDsl(ts, checker, node);
    }
    node = node.parent;
  }
  return false;
}

function innermostNodeAt(
  ts: typeof TS,
  file: TS.SourceFile,
  position: number
): TS.Node {
  let current: TS.Node = file;
  for (;;) {
    let next: TS.Node | undefined;
    current.forEachChild((child) => {
      if (next) return;
      if (child.getStart(file) <= position && position < child.getEnd()) {
        next = child;
      }
    });
    if (!next) return current;
    current = next;
  }
}

function calleeIsDsl(
  ts: typeof TS,
  checker: TS.TypeChecker,
  call: TS.CallExpression | TS.TaggedTemplateExpression
): boolean {
  const callee = ts.isCallExpression(call) ? call.expression : call.tag;
  let symbol = checker.getSymbolAtLocation(callee);
  if (symbol && symbol.flags & ts.SymbolFlags.Alias) {
    symbol = checker.getAliasedSymbol(symbol);
  }
  const declarations = symbol?.declarations ?? [];
  if (declarations.length > 0) {
    return declarations.some((declaration) =>
      declaration.getSourceFile().fileName.startsWith(TYPES_ROOT)
    );
  }
  // `node.output` is a call signature on a property type rather than a
  // declared function; the signature still points into the declarations.
  const signature = checker.getResolvedSignature(call);
  const declaration = signature?.getDeclaration();
  return (
    declaration !== undefined &&
    declaration.getSourceFile().fileName.startsWith(TYPES_ROOT)
  );
}
