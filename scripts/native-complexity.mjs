/**
 * C/C++20 McCabe cyclomatic complexity, source line counts, and `native-rules`
 * marker extraction for native/* packages.
 *
 * Keeps nested lambdas folded inside their enclosing function and counts:
 *   CC = 1 + if + for + while + case + default + catch + ?: + && + ||
 * (matching the TypeScript McCabe rules in scripts/crap-score.mjs, without
 * double-counting `do` in `do { ... } while (...);`).
 */
import { existsSync, readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";

export const NATIVE_CPP_EXTENSIONS = new Set([
  ".c",
  ".cc",
  ".cpp",
  ".cxx",
  ".mm",
  ".h",
  ".hh",
  ".hpp",
  ".hxx"
]);

const EXCLUDED_NATIVE_FILE =
  /^(?:tst_[^/]+|test_[^/]+|[^/]+_tests?)\.[^/]+$/;
const SKIP_DIR_NAMES = new Set([
  "_deps",
  "third_party",
  "vendor",
  "node_modules",
  "test",
  "tests",
  "unittest",
  "unittests",
  "bench",
  "benchmarks",
  "spike",
  "spikes",
  "example",
  "examples",
  "demo",
  "tools",
  "generated",
  "test_app"
]);

const DECISION_KEYWORDS = new Set(["if", "for", "while", "case", "default", "catch"]);
const CONTROL_KEYWORDS = new Set(["if", "for", "while", "switch", "catch", "else", "do"]);
const TYPE_KEYWORDS = new Set(["class", "struct", "union", "enum"]);
const NON_FUNC_PARENS = new Set([
  "decltype",
  "alignas",
  "sizeof",
  "alignof",
  "static_assert",
  "noexcept",
  "explicit",
  "requires",
  "__attribute__",
  "__declspec",
  "typeof",
  "typeid",
  "Q_PROPERTY",
  "Q_DECLARE_FLAGS",
  "Q_ENUM",
  "Q_FLAG",
  "QT_WARNING_PUSH",
  "QT_WARNING_DISABLE_DEPRECATED"
]);
const ACCESS_LABELS = new Set(["public", "protected", "private", "signals", "slots", "Q_SIGNALS", "Q_SLOTS"]);
const POST_PARAM_KEYWORDS = new Set([
  "const",
  "volatile",
  "override",
  "final",
  "noexcept",
  "requires",
  "throw",
  "try",
  "__attribute__",
  "NT_ACQUIRE",
  "NT_RELEASE",
  "NT_REQUIRES",
  "NT_EXCLUDES",
  "NT_GUARDED_BY",
  "NT_NO_THREAD_SAFETY_ANALYSIS",
  "NT_CAPABILITY",
  "NT_SCOPED_CAPABILITY",
  "Q_DECL_OVERRIDE",
  "Q_DECL_FINAL",
  "Q_DECL_NOEXCEPT"
]);
const OPERATOR_WORD_TARGETS = new Set(["new", "delete", "co_await"]);
const REQUIRES_EXPR_PRECEDERS = new Set(["requires", "&&", "||", "and", "or", "not", "=", "!", "(", ","]);
const CONSTRAINT_CONNECTORS = new Set(["&&", "||", "and", "or"]);
const CONSTRAINT_UNARY = new Set(["!", "not"]);
const RVALUE_REF_PREV_KEYWORDS = new Set([
  "auto",
  "const",
  "volatile",
  "void",
  "bool",
  "char",
  "char8_t",
  "char16_t",
  "char32_t",
  "wchar_t",
  "short",
  "int",
  "long",
  "signed",
  "unsigned",
  "float",
  "double"
]);
const NON_EXPR_AFTER_ANDAND = new Set([")", ">", ",", ";", "]", "}", "{", "="]);
const TYPE_DECL_PREFIX_KEYWORDS = new Set([
  "const",
  "volatile",
  "constexpr",
  "constinit",
  "static",
  "thread_local",
  "typename",
  "struct",
  "class",
  "enum",
  "union"
]);
const NON_TYPE_VALUE_KEYWORDS = new Set([
  "true",
  "false",
  "nullptr",
  "this",
  "return",
  "co_await",
  "co_yield",
  "throw",
  "sizeof",
  "alignof",
  "noexcept",
  "new",
  "delete",
  "and",
  "or",
  "not"
]);
const COND_DECL_KEYWORDS = new Set(["if", "while", "for", "switch"]);
const LAMBDA_PRECEDING_KEYWORDS = new Set([
  "return",
  "co_return",
  "co_yield",
  "throw",
  "case",
  "else",
  "do",
  "and",
  "or",
  "not"
]);
const NON_DECL_STMT_KEYWORDS = new Set([
  "if",
  "else",
  "for",
  "while",
  "do",
  "switch",
  "case",
  "default",
  "return",
  "throw",
  "break",
  "continue",
  "goto",
  "try",
  "catch",
  "co_return",
  "co_yield",
  "co_await",
  "using",
  "typedef",
  "namespace",
  "delete",
  "new",
  "sizeof",
  "alignof",
  "static_assert",
  "and",
  "or",
  "not",
  "true",
  "false",
  "nullptr",
  "this"
]);
const LOCAL_DECL_PREFIX_KEYWORDS = new Set([
  ...TYPE_DECL_PREFIX_KEYWORDS,
  "inline",
  "mutable",
  "register",
  "extern"
]);

function extOf(path) {
  const dot = path.lastIndexOf(".");
  return dot >= 0 ? path.slice(dot) : "";
}

function isExcludedNativeDirName(name) {
  const lower = name.toLowerCase();
  return name.startsWith(".") || lower.startsWith("build") || SKIP_DIR_NAMES.has(lower);
}

/** True when a repo-relative path belongs to non-test C/C++ native source. */
export function isNativeSourceFile(relPath) {
  const normalized = relPath.split(sep).join("/").replace(/^\.\//, "");
  if (!normalized.startsWith("native/")) {
    return false;
  }
  const segments = normalized.split("/");
  const fileName = segments.at(-1) ?? "";
  if (!fileName || fileName.startsWith(".") || !NATIVE_CPP_EXTENSIONS.has(extOf(fileName))) {
    return false;
  }
  const dirSegments = segments.slice(1, -1);
  if (dirSegments.some((seg) => isExcludedNativeDirName(seg))) {
    return false;
  }
  if (EXCLUDED_NATIVE_FILE.test(fileName)) {
    return false;
  }
  return true;
}

/** Every non-test C/C++ source/header file under native/<name>, sorted cleanly. */
export function nativePackageSourceFiles(name, root) {
  const pkgDir = join(root, "native", name);
  if (!existsSync(pkgDir)) {
    return [];
  }
  const files = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith(".")) {
        continue;
      }
      const abs = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!isExcludedNativeDirName(entry.name)) {
          walk(abs);
        }
      } else {
        const rel = relative(root, abs).split(sep).join("/");
        if (isNativeSourceFile(rel)) {
          files.push(abs);
        }
      }
    }
  };
  walk(pkgDir);
  files.sort();
  return files;
}

/** Every native/* directory with at least one C/C++ source file, sorted by name. */
export function listNativePackages(root) {
  const nativeDir = join(root, "native");
  if (!existsSync(nativeDir)) {
    return [];
  }
  return readdirSync(nativeDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name !== "cmake" && !isExcludedNativeDirName(entry.name))
    .map((entry) => entry.name)
    .filter((name) => nativePackageSourceFiles(name, root).length > 0)
    .sort();
}

/** Count `// native-rules #N:` debt markers in a source file. */
export function countNativeRuleMarkers(source) {
  const counts = {};
  const re = /\/\/\s*native-rules\s*#(\d+)/g;
  for (let match = re.exec(source); match !== null; match = re.exec(source)) {
    const key = `native-rules #${match[1]}`;
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}

function isIdentStart(ch) {
  return (ch >= "A" && ch <= "Z") || (ch >= "a" && ch <= "z") || ch === "_" || ch === "$";
}

function isIdentPart(ch) {
  return isIdentStart(ch) || (ch >= "0" && ch <= "9");
}

function isDigit(ch) {
  return ch >= "0" && ch <= "9";
}

function stringPrefixLength(source, index) {
  if (source.startsWith("u8", index)) return 2;
  const ch = source[index];
  if (ch === "u" || ch === "U" || ch === "L") return 1;
  return 0;
}

function scanQuoted(source, start, quote, lineRef) {
  let i = start + 1;
  while (i < source.length) {
    const ch = source[i];
    if (ch === "\\") {
      if (source[i + 1] === "\r" && source[i + 2] === "\n") {
        lineRef.value += 1;
        i += 3;
      } else {
        if (source[i + 1] === "\n") {
          lineRef.value += 1;
        }
        i += 2;
      }
      continue;
    }
    if (ch === "\n") {
      lineRef.value += 1;
      return i + 1;
    }
    i += 1;
    if (ch === quote) {
      return i;
    }
  }
  return i;
}

function tryScanRawString(source, start, lineRef) {
  const prefixLen = stringPrefixLength(source, start);
  const rPos = start + prefixLen;
  if (source[rPos] !== "R" || source[rPos + 1] !== '"') {
    return null;
  }
  const delimStart = rPos + 2;
  const paren = source.indexOf("(", delimStart);
  if (paren < 0 || paren - delimStart > 16) {
    return null;
  }
  const delim = source.slice(delimStart, paren);
  if (/[\s()\\]/.test(delim)) {
    return null;
  }
  const closer = `)${delim}"`;
  const end = source.indexOf(closer, paren + 1);
  const limit = end >= 0 ? end + closer.length : source.length;
  for (let i = paren + 1; i < limit; i += 1) {
    if (source[i] === "\n") {
      lineRef.value += 1;
    }
  }
  return limit;
}

function scanNumber(source, start) {
  let i = start;
  if (source[i] === ".") {
    i += 1;
  }
  while (i < source.length) {
    const ch = source[i];
    if (isIdentPart(ch) || ch === ".") {
      i += 1;
      continue;
    }
    if ((ch === "+" || ch === "-") && i > start && (source[i - 1] === "e" || source[i - 1] === "E" || source[i - 1] === "p" || source[i - 1] === "P")) {
      i += 1;
      continue;
    }
    // C++14 digit separator: only when flanked on the right by an alphanumeric digit.
    if (ch === "'" && i + 1 < source.length && isIdentPart(source[i + 1])) {
      i += 2;
      continue;
    }
    break;
  }
  return i;
}

function countSpanLines(source, start, end, state) {
  for (let k = start; k < end; k += 1) {
    const ch = source[k];
    if (ch === "\n") {
      if (state.lineHasCode) {
        state.count += 1;
        state.lineHasCode = false;
      }
    } else if (ch !== " " && ch !== "\t" && ch !== "\r" && ch !== "\v" && ch !== "\f") {
      state.lineHasCode = true;
    }
  }
}

/** Count non-blank, non-comment C/C++ lines. */
export function nonBlankCppLines(source) {
  const state = { count: 0, lineHasCode: false };
  let i = 0;
  const lineRef = { value: 1 };
  while (i < source.length) {
    const ch = source[i];
    if (ch === "\n") {
      if (state.lineHasCode) {
        state.count += 1;
        state.lineHasCode = false;
      }
      i += 1;
      continue;
    }
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\v" || ch === "\f") {
      i += 1;
      continue;
    }
    if (ch === "/" && source[i + 1] === "/") {
      i += 2;
      while (i < source.length && source[i] !== "\n") {
        i += 1;
      }
      continue;
    }
    if (ch === "/" && source[i + 1] === "*") {
      i += 2;
      while (i < source.length && !(source[i] === "*" && source[i + 1] === "/")) {
        if (source[i] === "\n") {
          if (state.lineHasCode) {
            state.count += 1;
            state.lineHasCode = false;
          }
        }
        i += 1;
      }
      i = Math.min(source.length, i + 2);
      continue;
    }
    const rawEnd = tryScanRawString(source, i, lineRef);
    if (rawEnd !== null) {
      countSpanLines(source, i, rawEnd, state);
      i = rawEnd;
      continue;
    }
    const prefixLen = stringPrefixLength(source, i);
    const afterPrefix = source[i + prefixLen];
    if (afterPrefix === '"' || afterPrefix === "'") {
      const end = scanQuoted(source, i + prefixLen, afterPrefix, lineRef);
      countSpanLines(source, i, end, state);
      i = end;
      continue;
    }
    if (isDigit(ch) || (ch === "." && isDigit(source[i + 1] ?? ""))) {
      state.lineHasCode = true;
      i = scanNumber(source, i);
      continue;
    }
    state.lineHasCode = true;
    i += 1;
  }
  if (state.lineHasCode) {
    state.count += 1;
  }
  return state.count;
}

const MULTI_OPS = [
  "<=>",
  "->*",
  ">>=",
  "<<=",
  "...",
  "::",
  "->",
  ".*",
  "&&",
  "||",
  "<=",
  ">=",
  "==",
  "!=",
  "<<",
  ">>",
  "++",
  "--",
  "+=",
  "-=",
  "*=",
  "/=",
  "%=",
  "^=",
  "&=",
  "|="
];

/**
 * Lex C/C++ source into tokens `{ kind, value, line }` while stripping
 * comments and preprocessor directives without losing line numbers.
 */
function tokenizeCpp(source) {
  const tokens = [];
  const lineRef = { value: 1 };
  let atLineStart = true;
  let i = 0;

  while (i < source.length) {
    const ch = source[i];
    if (ch === "\n") {
      lineRef.value += 1;
      atLineStart = true;
      i += 1;
      continue;
    }
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\v" || ch === "\f") {
      i += 1;
      continue;
    }
    if (ch === "\\" && (source[i + 1] === "\n" || (source[i + 1] === "\r" && source[i + 2] === "\n"))) {
      lineRef.value += 1;
      i += source[i + 1] === "\r" ? 3 : 2;
      continue;
    }
    if (ch === "/" && source[i + 1] === "/") {
      i += 2;
      while (i < source.length && source[i] !== "\n") {
        if (source[i] === "\\" && source[i + 1] === "\n") {
          lineRef.value += 1;
          i += 2;
          continue;
        }
        i += 1;
      }
      continue;
    }
    if (ch === "/" && source[i + 1] === "*") {
      i += 2;
      while (i < source.length && !(source[i] === "*" && source[i + 1] === "/")) {
        if (source[i] === "\n") {
          lineRef.value += 1;
        }
        i += 1;
      }
      i = Math.min(source.length, i + 2);
      continue;
    }

    // Skip preprocessor lines (#include, #if, #define, etc.), preserving line counts.
    if (atLineStart && ch === "#") {
      i += 1;
      while (i < source.length) {
        if (source[i] === "\\" && (source[i + 1] === "\n" || (source[i + 1] === "\r" && source[i + 2] === "\n"))) {
          lineRef.value += 1;
          i += source[i + 1] === "\r" ? 3 : 2;
          continue;
        }
        if (source[i] === "/" && source[i + 1] === "*") {
          i += 2;
          while (i < source.length && !(source[i] === "*" && source[i + 1] === "/")) {
            if (source[i] === "\n") {
              lineRef.value += 1;
            }
            i += 1;
          }
          i = Math.min(source.length, i + 2);
          continue;
        }
        if (source[i] === "\n") {
          lineRef.value += 1;
          atLineStart = true;
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }

    atLineStart = false;
    const tokenLine = lineRef.value;

    const rawEnd = tryScanRawString(source, i, lineRef);
    if (rawEnd !== null) {
      tokens.push({ kind: "string", value: '""', line: tokenLine });
      i = rawEnd;
      continue;
    }

    const prefixLen = stringPrefixLength(source, i);
    const quoteChar = source[i + prefixLen];
    if (quoteChar === '"' || quoteChar === "'") {
      i = scanQuoted(source, i + prefixLen, quoteChar, lineRef);
      tokens.push({ kind: quoteChar === '"' ? "string" : "char", value: quoteChar === '"' ? '""' : "''", line: tokenLine });
      continue;
    }

    if (isDigit(ch) || (ch === "." && isDigit(source[i + 1] ?? ""))) {
      const end = scanNumber(source, i);
      tokens.push({ kind: "number", value: source.slice(i, end), line: tokenLine });
      i = end;
      continue;
    }

    if (isIdentStart(ch)) {
      let end = i + 1;
      while (end < source.length && isIdentPart(source[end])) {
        end += 1;
      }
      tokens.push({ kind: "ident", value: source.slice(i, end), line: tokenLine });
      i = end;
      continue;
    }

    let matchedOp = null;
    for (const op of MULTI_OPS) {
      if (source.startsWith(op, i)) {
        matchedOp = op;
        break;
      }
    }
    if (matchedOp) {
      tokens.push({ kind: "op", value: matchedOp, line: tokenLine });
      i += matchedOp.length;
      continue;
    }

    tokens.push({ kind: "punct", value: ch, line: tokenLine });
    i += 1;
  }

  return tokens;
}

function matchingClose(tokens, openIdx, openVal, closeVal) {
  let depth = 0;
  for (let i = openIdx; i < tokens.length; i += 1) {
    if (tokens[i].value === openVal) {
      depth += 1;
    } else if (tokens[i].value === closeVal) {
      depth -= 1;
      if (depth === 0) {
        return i;
      }
    }
  }
  return tokens.length - 1;
}

function matchingOpen(tokens, closeIdx, openVal, closeVal, minIdx = 0) {
  let depth = 0;
  for (let i = closeIdx; i >= minIdx; i -= 1) {
    if (tokens[i].value === closeVal) {
      depth += 1;
    } else if (tokens[i].value === openVal) {
      depth -= 1;
      if (depth === 0) {
        return i;
      }
    }
  }
  return -1;
}

function skipBalanced(tokens, openIdx, openVal, closeVal) {
  return matchingClose(tokens, openIdx, openVal, closeVal) + 1;
}

function skipTemplateArgs(tokens, openIdx, limitIdx) {
  if (tokens[openIdx]?.value !== "<") return -1;
  let depth = 0;
  let j = openIdx;
  while (j < limitIdx) {
    const val = tokens[j].value;
    if (val === "(") {
      j = skipBalanced(tokens, j, "(", ")");
      continue;
    }
    if (val === "[") {
      j = skipBalanced(tokens, j, "[", "]");
      continue;
    }
    if (val === "{" || val === ";") {
      return -1;
    }
    if (val === "<") {
      depth += 1;
    } else if (val === ">") {
      depth -= 1;
      if (depth === 0) return j + 1;
    } else if (val === ">>") {
      depth -= 2;
      if (depth <= 0) return j + 1;
    }
    j += 1;
  }
  return -1;
}

function walkBackTemplateArgs(tokens, closeIdx, minIdx) {
  let depth = 0;
  let q = closeIdx;
  while (q >= minIdx) {
    const val = tokens[q].value;
    if (val === ")") {
      const open = matchingOpen(tokens, q, "(", ")", minIdx);
      if (open < 0) return -1;
      q = open - 1;
      continue;
    }
    if (val === "]") {
      const open = matchingOpen(tokens, q, "[", "]", minIdx);
      if (open < 0) return -1;
      q = open - 1;
      continue;
    }
    if (val === ">") depth += 1;
    else if (val === ">>") depth += 2;
    else if (val === "<") {
      depth -= 1;
      if (depth <= 0) return q;
    }
    q -= 1;
  }
  return -1;
}

function readQualifiedNameEnd(tokens, idx) {
  let i = idx;
  if (i >= tokens.length) return -1;
  if (tokens[i].value === "::") i += 1;
  while (i < tokens.length) {
    if (tokens[i].kind === "ident" && tokens[i].value === "operator") {
      return i;
    }
    if (tokens[i].value === "~" && tokens[i + 1]?.kind === "ident") {
      i += 2;
      break;
    }
    if (tokens[i].kind !== "ident") {
      break;
    }
    i += 1;
    if (tokens[i]?.value === "<") {
      // Skip explicit template arguments on a qualifier (`Foo<T>::bar`), only when balanced before `::`.
      let depth = 0;
      let j = i;
      while (j < tokens.length) {
        if (tokens[j].value === "(" || tokens[j].value === "[" || tokens[j].value === "{") {
          j = -1;
          break;
        }
        if (tokens[j].value === "<") depth += 1;
        else if (tokens[j].value === ">") {
          depth -= 1;
          if (depth === 0) {
            j += 1;
            break;
          }
        } else if (tokens[j].value === ">>") {
          depth -= 2;
          if (depth <= 0) {
            j += 1;
            break;
          }
        }
        j += 1;
      }
      if (j > i && tokens[j]?.value === "::") {
        i = j;
      }
    }
    if (tokens[i]?.value === "::") {
      i += 1;
      if (tokens[i]?.value === "template") {
        i += 1;
      }
      continue;
    }
    break;
  }
  return i;
}

function formatName(tokens, startIdx, endIdx) {
  const parts = [];
  for (let i = startIdx; i < endIdx; i += 1) {
    const val = tokens[i].value;
    if (val === "<" && parts.at(-1) !== "operator") {
      // Drop template argument noise from qualified names (`Foo<T>::bar` -> `Foo::bar`).
      let depth = 0;
      while (i < endIdx) {
        if (tokens[i].value === "<") depth += 1;
        else if (tokens[i].value === ">") {
          depth -= 1;
          if (depth === 0) break;
        } else if (tokens[i].value === ">>") {
          depth -= 2;
          if (depth <= 0) break;
        }
        i += 1;
      }
      continue;
    }
    if (val === "template" && parts.at(-1) === "::") {
      continue;
    }
    parts.push(val);
  }
  return parts.join("");
}

/**
 * Inspect declaration-scope tokens `[startIdx, braceIdx)` right before `{`.
 * Returns `null` when the block is a namespace, type definition, variable
 * initializer, or constraint expression; otherwise returns `{ name, line, hasCtorInit, isFunctionTry }`.
 */
function parseFunctionHeader(tokens, startIdx, braceIdx) {
  if (startIdx >= braceIdx) {
    return null;
  }

  let i = startIdx;
  while (i < braceIdx) {
    const t = tokens[i];
    // Skip C++ attributes `[[...]]`.
    if (t.value === "[" && tokens[i + 1]?.value === "[") {
      i = skipBalanced(tokens, i, "[", "]");
      continue;
    }
    // Skip `extern "C"` prefix on standalone function definitions; return null for linkage blocks (`extern "C" { ... }`).
    if (t.value === "extern" && tokens[i + 1]?.kind === "string") {
      if (i + 2 === braceIdx) {
        return null;
      }
      i += 2;
      continue;
    }
    // Skip `template <...>`.
    if (t.value === "template" && tokens[i + 1]?.value === "<") {
      const afterTpl = skipTemplateArgs(tokens, i + 1, braceIdx);
      if (afterTpl > i + 1) {
        i = afterTpl;
      } else {
        break;
      }
      // Also skip top-level requires-clause after `template <...>`: `requires (...)`, `requires requires(...) { ... }`, or `requires C<T> and requires(...) { ... }`.
      if (tokens[i]?.value === "requires") {
        i = skipRequiresClause(tokens, i, braceIdx);
      }
      continue;
    }
    break;
  }

  if (i >= braceIdx) {
    return null;
  }
  const bodyStart = i;

  // Check namespace (`namespace x {` or `inline namespace x {`).
  if (
    tokens[bodyStart].value === "namespace" ||
    (tokens[bodyStart].value === "inline" && tokens[bodyStart + 1]?.value === "namespace")
  ) {
    return null;
  }

  // Scan top-level tokens up to `{` to find the parameter list `(...)` and validate no `=` initializer precedes it.
  let paramOpen = -1;
  let paramClose = -1;
  let nameStart = -1;
  let nameEnd = -1;
  let seesTypeBeforeParam = false;

  for (let p = bodyStart; p < braceIdx; ) {
    const tok = tokens[p];
    if (tok.value === "[" && tokens[p + 1]?.value === "[") {
      p = skipBalanced(tokens, p, "[", "]");
      continue;
    }
    if (tok.value === "=") {
      // Variable / aggregate initializer before any function declarator (e.g. `const bool ok = []{...}`).
      return null;
    }
    if (tok.value === "operator") {
      // Find the start of any `Qual::` prefix immediately before `operator`.
      let nStart = p;
      while (nStart > bodyStart && tokens[nStart - 1].value === "::") {
        let q = nStart - 2;
        if (q >= bodyStart && (tokens[q].value === ">" || tokens[q].value === ">>")) {
          const tplOpen = walkBackTemplateArgs(tokens, q, bodyStart);
          q = tplOpen >= 0 ? tplOpen - 1 : -1;
        }
        if (q >= bodyStart && tokens[q].kind === "ident") {
          nStart = q;
        } else {
          nStart -= 1;
          break;
        }
      }
      let opIdx = p + 1;
      if (opIdx < braceIdx && tokens[opIdx].value === "(" && tokens[opIdx + 1]?.value === ")") {
        opIdx += 2;
      } else if (opIdx < braceIdx && tokens[opIdx].value === "[" && tokens[opIdx + 1]?.value === "]") {
        opIdx += 2;
      } else if (opIdx < braceIdx && tokens[opIdx].kind === "string" && tokens[opIdx + 1]?.kind === "ident") {
        opIdx += 2;
      } else if (opIdx < braceIdx && OPERATOR_WORD_TARGETS.has(tokens[opIdx].value)) {
        opIdx += 1;
        if (tokens[opIdx]?.value === "[" && tokens[opIdx + 1]?.value === "]") opIdx += 2;
      } else {
        while (opIdx < braceIdx && tokens[opIdx].value !== "(") {
          opIdx += 1;
        }
      }
      if (opIdx < braceIdx && tokens[opIdx].value === "(") {
        nameStart = nStart;
        nameEnd = opIdx;
        paramOpen = opIdx;
        paramClose = matchingClose(tokens, opIdx, "(", ")");
        break;
      }
      return null;
    }

    if (TYPE_KEYWORDS.has(tok.value) && p === bodyStart) {
      seesTypeBeforeParam = true;
      p += 1;
      continue;
    }
    if (tok.value === "{" || tok.value === ":" || tok.value === "requires") {
      // Type body or base clause or standalone brace init before any parameter list.
      return null;
    }
    if (tok.value === "<") {
      // Skip balanced template arguments (`std::function<void(...)>`, `Foo<Bar<T>>`) so parens inside them are not mistaken for the declarator.
      const afterTpl = skipTemplateArgs(tokens, p, braceIdx);
      if (afterTpl > p) {
        p = afterTpl;
        continue;
      }
    }
    if (tok.kind === "ident" && NON_FUNC_PARENS.has(tok.value) && tokens[p + 1]?.value === "(") {
      p = skipBalanced(tokens, p + 1, "(", ")");
      continue;
    }
    if (tok.value === "(") {
      const prev = tokens[p - 1];
      if (!prev || CONTROL_KEYWORDS.has(prev.value)) {
        return null;
      }
      let qStart = p - 1;
      if (prev.value === ">" || prev.value === ">>") {
        const tplOpen = walkBackTemplateArgs(tokens, p - 1, bodyStart);
        if (tplOpen > bodyStart && tokens[tplOpen - 1]?.kind === "ident") {
          qStart = tplOpen - 1;
        } else {
          p = skipBalanced(tokens, p, "(", ")");
          continue;
        }
      } else if (p === bodyStart || (prev.kind !== "ident" && prev.value !== "*")) {
        // Parenthesized expression / member pointer or cast; scan inside or abort.
        if (p + 1 < braceIdx && (tokens[p + 1].value === "*" || tokens[p + 1].value === "(")) {
          // Possible function-pointer return `int (*fn(int))(int)` -> scan inside parens for inner identifier + `(`
          const innerClose = matchingClose(tokens, p, "(", ")");
          if (innerClose > p + 2 && tokens[innerClose + 1]?.value === "(") {
            let innerNameIdx = innerClose - 1;
            if (tokens[innerNameIdx].value === ")") {
              // Find the name right before inner `(`
              for (let k = p + 1; k < innerClose; k += 1) {
                if (tokens[k].value === "(" && tokens[k - 1]?.kind === "ident") {
                  innerNameIdx = k - 1;
                  break;
                }
              }
            }
            if (tokens[innerNameIdx]?.kind === "ident") {
              nameStart = innerNameIdx;
              nameEnd = innerNameIdx + 1;
              paramOpen = innerClose + 1;
              paramClose = matchingClose(tokens, paramOpen, "(", ")");
              break;
            }
          }
        }
        p = skipBalanced(tokens, p, "(", ")");
        continue;
      }

      // Identifier immediately before `(` (or before `<...>`): walk backward over `Qual::...::[~]Ident`.
      if (tokens[qStart - 1]?.value === "~") {
        qStart -= 1;
      }
      while (qStart > bodyStart && tokens[qStart - 1].value === "::") {
        let q = qStart - 2;
        if (q >= bodyStart && (tokens[q].value === ">" || tokens[q].value === ">>")) {
          const tplOpen = walkBackTemplateArgs(tokens, q, bodyStart);
          q = tplOpen >= 0 ? tplOpen - 1 : -1;
        }
        if (q >= bodyStart && tokens[q].kind === "ident") {
          qStart = q;
        } else {
          break;
        }
      }
      // If a macro wrapper precedes a real type/name, continue if `{` isn't next — check what follows `)`!
      const closeIdx = matchingClose(tokens, p, "(", ")");
      const after = tokens[closeIdx + 1];
      if (
        after &&
        after.kind === "ident" &&
        !POST_PARAM_KEYWORDS.has(after.value) &&
        after.value !== "::"
      ) {
        // Likely a function-like return/attribute macro (`EXPORT(foo) void bar(...)`) -> keep scanning.
        p = closeIdx + 1;
        continue;
      }

      nameStart = qStart;
      nameEnd = p;
      paramOpen = p;
      paramClose = closeIdx;
      break;
    }
    p += 1;
  }

  if (paramOpen < 0 || paramClose >= braceIdx) {
    return null;
  }
  if (seesTypeBeforeParam && paramOpen > braceIdx) {
    return null;
  }

  // Validate post-parameter tokens `[paramClose + 1, braceIdx)`.
  let hasCtorInit = false;
  let ctorInitIdx = -1;
  let isFunctionTry = false;
  for (let k = paramClose + 1; k < braceIdx; ) {
    const tok = tokens[k];
    if (tok.value === ":") {
      hasCtorInit = true;
      ctorInitIdx = k;
      break;
    }
    if (tok.value === "try") {
      isFunctionTry = true;
      k += 1;
      continue;
    }
    if (tok.value === "=" || tok.value === ";") {
      return null;
    }
    if (tok.value === "(") {
      k = skipBalanced(tokens, k, "(", ")");
      continue;
    }
    if (tok.value === "[") {
      k = skipBalanced(tokens, k, "[", "]");
      continue;
    }
    if (tok.value === "{") {
      k = skipBalanced(tokens, k, "{", "}");
      continue;
    }
    k += 1;
  }

  const name = formatName(tokens, nameStart, nameEnd);
  if (!name) {
    return null;
  }

  return {
    name,
    line: tokens[nameStart].line,
    hasCtorInit,
    ctorInitIdx,
    isFunctionTry,
    paramOpen,
    paramClose
  };
}

/** Skip a C++20 `requires <constraint-logical-or-expression>` clause starting at `reqIdx`. */
function skipRequiresClause(tokens, reqIdx, limitIdx) {
  if (tokens[reqIdx]?.value !== "requires") return reqIdx;
  let i = reqIdx + 1;
  while (i < limitIdx) {
    while (i < limitIdx && CONSTRAINT_UNARY.has(tokens[i].value)) {
      i += 1;
    }
    if (i >= limitIdx) break;

    const tok = tokens[i];
    if (tok.value === "requires") {
      // Nested requires-expression: `requires [(params)] { ... }`
      i += 1;
      if (i < limitIdx && tokens[i].value === "(") {
        i = skipBalanced(tokens, i, "(", ")");
      }
      if (i < limitIdx && tokens[i].value === "{") {
        i = skipBalanced(tokens, i, "{", "}");
      }
    } else if (tok.value === "(") {
      i = skipBalanced(tokens, i, "(", ")");
    } else if (tok.kind === "ident" || tok.value === "::" || tok.kind === "number") {
      if (tok.value === "::") i += 1;
      while (i < limitIdx) {
        if (tokens[i].value === "template" && tokens[i - 1]?.value === "::") {
          i += 1;
          continue;
        }
        if (tokens[i].kind === "ident" || tokens[i].kind === "number") {
          i += 1;
          if (i < limitIdx && tokens[i].value === "<") {
            const afterTpl = skipTemplateArgs(tokens, i, limitIdx);
            if (afterTpl > i) {
              i = afterTpl;
            }
          }
          if (i < limitIdx && tokens[i].value === "::") {
            i += 1;
            continue;
          }
        }
        break;
      }
    } else {
      break;
    }

    if (i < limitIdx && CONSTRAINT_CONNECTORS.has(tokens[i].value)) {
      i += 1;
      continue;
    }
    break;
  }
  return i;
}

/** Determine whether a `{` at `braceIdx` in a constructor initializer list is a member-init rather than body. */
function isCtorInitializerBrace(tokens, braceIdx) {
  const closeIdx = matchingClose(tokens, braceIdx, "{", "}");
  let nextIdx = closeIdx + 1;
  if (tokens[nextIdx]?.value === "...") {
    nextIdx += 1;
  }
  const next = tokens[nextIdx];
  return Boolean(next && (next.value === "," || next.value === "{" || next.value === "try"));
}

/** Determine whether `{` is a C++20 `requires (...) { ... }` or `requires { ... }` expression in a header. */
function isConstraintRequiresBrace(tokens, startIdx, braceIdx) {
  if (braceIdx <= startIdx) return false;
  const prev = tokens[braceIdx - 1];
  if (prev.value === "requires") {
    return true;
  }
  if (prev.value !== ")") {
    return false;
  }
  const openParen = matchingOpen(tokens, braceIdx - 1, "(", ")", startIdx);
  if (openParen <= startIdx || tokens[openParen - 1]?.value !== "requires") {
    return false;
  }
  const reqIdx = openParen - 1;
  const beforeReq = tokens[reqIdx - 1]?.value;
  if (!REQUIRES_EXPR_PRECEDERS.has(beforeReq)) {
    return false;
  }

  // Distinguish a nested requires-expression (inside a requires-clause or after `=`)
  // from a function's own trailing requires-clause after a ref-qualifier (`void f() && requires (cond) {`).
  let i = startIdx;
  while (i < reqIdx) {
    const tok = tokens[i];
    if (tok.value === "[" && tokens[i + 1]?.value === "[") {
      i = skipBalanced(tokens, i, "[", "]");
      continue;
    }
    if (tok.value === "extern" && tokens[i + 1]?.kind === "string") {
      i += 2;
      continue;
    }
    if (tok.value === "template" && tokens[i + 1]?.value === "<") {
      const afterTpl = skipTemplateArgs(tokens, i + 1, tokens.length);
      if (afterTpl > i + 1) {
        if (reqIdx < afterTpl) return true;
        i = afterTpl;
        if (tokens[i]?.value === "requires") {
          if (i === reqIdx) return false;
          const afterReq = skipRequiresClause(tokens, i, tokens.length);
          if (braceIdx < afterReq) return true;
          i = afterReq;
        }
        continue;
      }
    }
    if (tok.value === "operator") {
      // Skip operator target (`operator=`, `operator==`, `operator()`, `operator[]`, etc.)
      // so `=` in `A& operator=(T&&) && requires (...) {` is never treated as a variable initializer.
      i += 1;
      if (i < reqIdx) {
        if (tokens[i].value === "(" && tokens[i + 1]?.value === ")") {
          i += 2;
        } else if (tokens[i].value === "[" && tokens[i + 1]?.value === "]") {
          i += 2;
        } else if (tokens[i].kind === "string" && tokens[i + 1]?.kind === "ident") {
          i += 2;
        } else if (OPERATOR_WORD_TARGETS.has(tokens[i].value)) {
          i += 1;
          if (tokens[i]?.value === "[" && tokens[i + 1]?.value === "]") i += 2;
        } else {
          while (i < reqIdx && tokens[i].value !== "(" && tokens[i].value !== ";") {
            if (tokens[i].value === "<" && tokens[i - 1]?.value !== "operator") {
              const afterTpl = skipTemplateArgs(tokens, i, reqIdx);
              if (afterTpl > i) {
                i = afterTpl;
                continue;
              }
            }
            i += 1;
          }
        }
      }
      continue;
    }
    if (tok.value === "=") {
      return true;
    }
    if (tok.value === "requires") {
      const afterReq = skipRequiresClause(tokens, i, tokens.length);
      if (braceIdx < afterReq) return true;
      i = afterReq;
      continue;
    }
    if (tok.value === "(") {
      i = skipBalanced(tokens, i, "(", ")");
      continue;
    }
    if (tok.value === "[") {
      i = skipBalanced(tokens, i, "[", "]");
      continue;
    }
    if (tok.value === "{") {
      i = skipBalanced(tokens, i, "{", "}");
      continue;
    }
    i += 1;
  }
  return false;
}

function computeDelimiterMaps(tokens, startIdx, endIdx) {
  const len = Math.max(0, endIdx - startIdx + 1);
  const closeOf = new Int32Array(len).fill(-1);
  const openOf = new Int32Array(len).fill(-1);
  const stack = [];
  const openParens = [];
  const openBrackets = [];
  const openBraces = [];
  for (let i = startIdx; i <= endIdx; i += 1) {
    const v = tokens[i].value;
    if (v === "(" || v === "[" || v === "{") {
      const pos = stack.length;
      stack.push(i);
      if (v === "(") openParens.push(pos);
      else if (v === "[") openBrackets.push(pos);
      else openBraces.push(pos);
    } else if (v === ")" || v === "]" || v === "}") {
      const kindStack = v === ")" ? openParens : v === "]" ? openBrackets : openBraces;
      if (kindStack.length === 0) continue;
      const targetPos = kindStack.pop();
      const openIdx = stack[targetPos];
      for (let s = stack.length - 1; s > targetPos; s -= 1) {
        const unclosedV = tokens[stack[s]].value;
        if (unclosedV === "(") openParens.pop();
        else if (unclosedV === "[") openBrackets.pop();
        else openBraces.pop();
      }
      stack.length = targetPos;
      closeOf[openIdx - startIdx] = i;
      openOf[i - startIdx] = openIdx;
    }
  }
  return {
    close(idx) {
      const k = idx - startIdx;
      return k >= 0 && k < len ? closeOf[k] : -1;
    },
    open(idx) {
      const k = idx - startIdx;
      return k >= 0 && k < len ? openOf[k] : -1;
    }
  };
}

function getCloseIdx(tokens, openIdx, delims) {
  if (delims) {
    const c = delims.close(openIdx);
    if (c >= 0) return c;
  }
  const v = tokens[openIdx]?.value;
  if (v === "(") return matchingClose(tokens, openIdx, "(", ")");
  if (v === "[") return matchingClose(tokens, openIdx, "[", "]");
  if (v === "{") return matchingClose(tokens, openIdx, "{", "}");
  return openIdx;
}

function getOpenIdx(tokens, closeIdx, minIdx, delims) {
  if (delims) {
    const o = delims.open(closeIdx);
    if (o >= minIdx) return o;
    if (o >= 0) return -1;
  }
  const v = tokens[closeIdx]?.value;
  if (v === ")") return matchingOpen(tokens, closeIdx, "(", ")", minIdx);
  if (v === "]") return matchingOpen(tokens, closeIdx, "[", "]", minIdx);
  if (v === "}") return matchingOpen(tokens, closeIdx, "{", "}", minIdx);
  return -1;
}

function isRangeForParen(tokens, openIdx, limitIdx, delims = null) {
  for (let i = openIdx + 1; i < limitIdx; i += 1) {
    const val = tokens[i].value;
    if (val === "(" || val === "[" || val === "{") {
      const c = getCloseIdx(tokens, i, delims);
      if (c <= i || c >= limitIdx) return false;
      i = c;
      continue;
    }
    if (val === ")" || val === "]" || val === "}" || val === ";" || val === "?") {
      return false;
    }
    if (val === ":") return true;
  }
  return false;
}

function condKeywordBeforeParen(tokens, openParenIdx) {
  const prev = tokens[openParenIdx - 1];
  if (!prev) return null;
  if (COND_DECL_KEYWORDS.has(prev.value)) return prev.value;
  if ((prev.value === "constexpr" || prev.value === "consteval") && tokens[openParenIdx - 2]?.value === "if") {
    return "if";
  }
  return null;
}

/**
 * Precompute matching `<...>` closing indices (pointing one past `>` or `>>`)
 * across `(startIdx, endIdx)` in a single linear pass, invalidating unmatched
 * `<` at `(`, `[`, `{`, `;`, and unmatched closers so repeated `<` comparisons
 * never trigger quadratic rescans.
 */
function computeTemplateCloses(tokens, startIdx, endIdx) {
  const closes = new Map();
  const scopeStack = [{ kind: "root", angles: [], hasSemi: false }];

  for (let i = startIdx + 1; i < endIdx; i += 1) {
    const val = tokens[i].value;
    if (val === "(" || val === "[") {
      scopeStack.push({ kind: val, angles: [], hasSemi: false });
      continue;
    }
    if (val === ")") {
      if (scopeStack.at(-1).kind === "(") {
        scopeStack.pop();
      } else {
        scopeStack.at(-1).angles.length = 0;
      }
      continue;
    }
    if (val === "]") {
      if (scopeStack.at(-1).kind === "[") {
        scopeStack.pop();
      } else {
        scopeStack.at(-1).angles.length = 0;
      }
      continue;
    }
    if (val === "{") {
      // Preserve parent template `<` openers across braced-init-lists like `Trait<Item, int{}>`;
      // statement blocks containing `;` invalidate parent `<` when their `}` closes.
      scopeStack.push({ kind: "{", angles: [], hasSemi: false });
      continue;
    }
    if (val === "}") {
      if (scopeStack.at(-1).kind === "{") {
        const closed = scopeStack.pop();
        if (closed.hasSemi) {
          scopeStack.at(-1).angles.length = 0;
          if (scopeStack.at(-1).kind === "{") {
            scopeStack.at(-1).hasSemi = true;
          }
        }
      } else {
        scopeStack.at(-1).angles.length = 0;
      }
      continue;
    }
    if (val === ";") {
      scopeStack.at(-1).angles.length = 0;
      if (scopeStack.at(-1).kind === "{") {
        scopeStack.at(-1).hasSemi = true;
      }
      continue;
    }
    if (val === "<") {
      scopeStack.at(-1).angles.push(i);
      continue;
    }
    if (val === ">") {
      const angles = scopeStack.at(-1).angles;
      if (angles.length > 0) {
        closes.set(angles.pop(), i + 1);
      }
      continue;
    }
    if (val === ">>") {
      const angles = scopeStack.at(-1).angles;
      if (angles.length > 0) {
        closes.set(angles.pop(), i + 1);
        if (angles.length > 0) {
          closes.set(angles.pop(), i + 1);
        }
      }
    }
  }

  return closes;
}

function extractLambdaCaptureNames(tokens, openBr, closeBr, templateCloses, delims) {
  const names = [];
  if (closeBr <= openBr + 1) return names;

  const processCapture = (s, e) => {
    let k = s;
    while (k < e && (tokens[k].value === "&" || tokens[k].value === "...")) {
      k += 1;
    }
    if (k >= e) return;
    const tok = tokens[k];
    if (
      tok.kind !== "ident" ||
      tok.value === "this" ||
      CONTROL_KEYWORDS.has(tok.value) ||
      NON_TYPE_VALUE_KEYWORDS.has(tok.value)
    ) {
      return;
    }
    const next = k + 1 < e ? tokens[k + 1].value : null;
    if (next === null || next === "=" || next === "(" || next === "{" || next === "...") {
      names.push(tok.value);
    }
  };

  let segStart = openBr + 1;
  for (let i = openBr + 1; i < closeBr; i += 1) {
    const v = tokens[i].value;
    if (v === "(" || v === "[" || v === "{") {
      const c = getCloseIdx(tokens, i, delims);
      if (c > i && c < closeBr) {
        i = c;
      }
      continue;
    }
    if (v === "<") {
      const afterTpl = canSkipTemplateAngle(tokens, i, closeBr, templateCloses, delims);
      if (afterTpl > i) {
        i = afterTpl - 1;
      }
      continue;
    }
    if (v === ",") {
      processCapture(segStart, i);
      segStart = i + 1;
    }
  }
  processCapture(segStart, closeBr);
  return names;
}

const LAMBDA_SPECIFIER_KEYWORDS = new Set(["mutable", "constexpr", "consteval", "static"]);

/**
 * Collect lambda parameter-list `(` indices and lambda body `{` indices (with
 * capture-list value names) inside `(startIdx, endIdx)` in a single linear pass.
 * Covers `[...]{`, `[...](...){`, C++20 `[...]<...>(...){`, specifiers, trailing
 * return types, and requires-clauses while excluding subscripts and `[[...]]` attributes.
 */
function collectLambdaInfo(tokens, startIdx, endIdx, templateCloses, delims) {
  const paramOpens = new Set();
  const bodyOpens = new Map();

  for (let i = startIdx + 1; i < endIdx; i += 1) {
    if (tokens[i].value !== "[") continue;
    const closeBr = delims.close(i);
    if (closeBr <= i || closeBr >= endIdx) continue;

    // Exclude C++ attributes `[[...]]`.
    if (tokens[i - 1]?.value === "[" || (tokens[i + 1]?.value === "[" && delims.close(i + 1) === closeBr - 1)) {
      continue;
    }

    const beforeBracket = tokens[i - 1];
    // Exclude subscript expressions: `arr[i]`, `"abc"[i]`, `'a'[i]`, `0[ptr]`, `fn()[0]`, `m[0][1]`,
    // while allowing lambdas after matched control condition `)` (e.g. `if (flag) [A=true]{ ... }();`)
    // and after `[[...]]` statement attributes.
    const isCondCloseParen =
      beforeBracket?.value === ")" &&
      (() => {
        const openP = delims.open(i - 1);
        return openP > startIdx && condKeywordBeforeParen(tokens, openP) !== null;
      })();
    const isAttrCloseBracket =
      beforeBracket?.value === "]" &&
      (() => {
        const openBr = delims.open(i - 1);
        return openBr > startIdx && tokens[openBr + 1]?.value === "[" && delims.close(openBr + 1) === i - 2;
      })();
    if (
      beforeBracket &&
      ((beforeBracket.kind === "ident" && !LAMBDA_PRECEDING_KEYWORDS.has(beforeBracket.value)) ||
        beforeBracket.kind === "string" ||
        beforeBracket.kind === "char" ||
        beforeBracket.kind === "number" ||
        (beforeBracket.value === ")" && !isCondCloseParen) ||
        (beforeBracket.value === "]" && !isAttrCloseBracket))
    ) {
      continue;
    }

    let j = closeBr + 1;
    // Optional C++20 lambda template parameter list `<...>` + optional requires-clause.
    if (j < endIdx && tokens[j].value === "<") {
      const afterTpl = templateCloses.get(j);
      if (afterTpl === undefined || afterTpl > endIdx) continue;
      j = afterTpl;
      if (j < endIdx && tokens[j].value === "requires") {
        j = skipRequiresClause(tokens, j, endIdx);
      }
    }

    // Optional attributes before `(`.
    while (j < endIdx && tokens[j].value === "[" && tokens[j + 1]?.value === "[") {
      const c = delims.close(j);
      if (c <= j || c >= endIdx) break;
      j = c + 1;
    }

    let paramOpen = -1;
    let paramClose = -1;
    if (j < endIdx && tokens[j].value === "(") {
      const c = delims.close(j);
      if (c <= j || c >= endIdx) continue;
      paramOpen = j;
      paramClose = c;
      j = c + 1;
    }

    // Optional specifiers (`mutable`, `constexpr`, `consteval`, `static`, `noexcept(...)`, attributes).
    while (j < endIdx) {
      const v = tokens[j].value;
      if (LAMBDA_SPECIFIER_KEYWORDS.has(v)) {
        j += 1;
        continue;
      }
      if (v === "noexcept") {
        j += 1;
        if (j < endIdx && tokens[j].value === "(") {
          const c = delims.close(j);
          if (c > j && c < endIdx) j = c + 1;
        }
        continue;
      }
      if (v === "[" && tokens[j + 1]?.value === "[") {
        const c = delims.close(j);
        if (c > j && c < endIdx) {
          j = c + 1;
          continue;
        }
      }
      break;
    }

    // Optional trailing return type `-> RetType`.
    if (j < endIdx && tokens[j].value === "->") {
      j += 1;
      while (j < endIdx) {
        const v = tokens[j].value;
        if (v === "{" || v === "requires") break;
        if (v === ";" || v === "}" || v === ")") {
          j = endIdx;
          break;
        }
        if (v === "(" || v === "[") {
          const c = delims.close(j);
          if (c <= j || c >= endIdx) {
            j = endIdx;
            break;
          }
          j = c + 1;
          continue;
        }
        if (v === "<") {
          const afterTpl = templateCloses.get(j);
          if (afterTpl !== undefined && afterTpl <= endIdx) {
            j = afterTpl;
            continue;
          }
        }
        j += 1;
      }
    }

    // Optional trailing requires-clause.
    if (j < endIdx && tokens[j].value === "requires") {
      j = skipRequiresClause(tokens, j, endIdx);
    }

    if (j < endIdx && tokens[j].value === "{") {
      const captureNames = extractLambdaCaptureNames(tokens, i, closeBr, templateCloses, delims);
      bodyOpens.set(j, { captureNames, paramOpen, paramClose });
      if (paramOpen >= 0) {
        paramOpens.add(paramOpen);
      }
    }
  }

  return { paramOpens, bodyOpens };
}

function canSkipTemplateAngle(tokens, angleIdx, limitIdx, templateCloses, delims = null) {
  const afterTpl = templateCloses.get(angleIdx);
  if (afterTpl === undefined || afterTpl > limitIdx) return -1;
  const prev = tokens[angleIdx - 1];
  if (prev && (prev.kind === "number" || prev.kind === "string" || prev.kind === "char")) {
    return -1;
  }
  for (let m = angleIdx + 1; m < afterTpl - 1; m += 1) {
    const v = tokens[m].value;
    if (v === "(" || v === "[" || v === "{") {
      const c = getCloseIdx(tokens, m, delims);
      if (c > m && c < afterTpl) {
        m = c;
      }
      continue;
    }
    if (v === "=") return -1;
  }
  return afterTpl;
}

/** Extract parameter identifier names from a `( ... )` parameter list (function, lambda, or catch). */
function extractParamNames(tokens, openIdx, closeIdx, templateCloses = null, delims = null) {
  const names = [];
  if (openIdx < 0 || closeIdx <= openIdx + 1) return names;
  const tplCloses = templateCloses ?? computeTemplateCloses(tokens, openIdx, closeIdx);

  const processSegment = (start, end) => {
    let s = start;
    while (s < end && tokens[s].value === "[" && tokens[s + 1]?.value === "[") {
      const c = getCloseIdx(tokens, s, delims);
      s = c >= s ? c + 1 : s + 1;
    }
    if (s >= end) return;

    // Truncate before any top-level `=` default argument using matched template spans only.
    let e = end;
    for (let k = s; k < end; k += 1) {
      const v = tokens[k].value;
      if (v === "(" || v === "[" || v === "{") {
        const c = getCloseIdx(tokens, k, delims);
        if (c > k && c < end) {
          k = c;
        }
        continue;
      }
      if (v === "<") {
        const afterTpl = canSkipTemplateAngle(tokens, k, end, tplCloses, delims);
        if (afterTpl > k) {
          k = afterTpl - 1;
        }
        continue;
      }
      if (v === "=") {
        e = k;
        break;
      }
    }
    if (s >= e) return;

    // Function-pointer parameter: `Ret (*cb)(Args...)` or `Ret (Cls::*cb)(Args...)`
    for (let k = s; k < e; k += 1) {
      if (tokens[k].value === "(") {
        const innerClose = getCloseIdx(tokens, k, delims);
        if (innerClose < e && tokens[innerClose + 1]?.value === "(") {
          const innerLast = tokens[innerClose - 1];
          const innerPrev = tokens[innerClose - 2];
          if (innerLast?.kind === "ident" && innerPrev?.value === "*") {
            names.push(innerLast.value);
            return;
          }
        }
        break;
      }
    }

    // Strip trailing array bounds `[...]`
    while (e > s && tokens[e - 1].value === "]") {
      const openBr = getOpenIdx(tokens, e - 1, s, delims);
      if (openBr < s) break;
      e = openBr;
    }
    if (e - s < 2) return;

    const last = tokens[e - 1];
    if (
      last.kind !== "ident" ||
      RVALUE_REF_PREV_KEYWORDS.has(last.value) ||
      LOCAL_DECL_PREFIX_KEYWORDS.has(last.value) ||
      NON_TYPE_VALUE_KEYWORDS.has(last.value) ||
      CONTROL_KEYWORDS.has(last.value)
    ) {
      return;
    }

    const prev = tokens[e - 2];
    if (prev.value === "::") return;
    if (prev.value === "const" || prev.value === "volatile") {
      let q = e - 2;
      while (q >= s && (tokens[q].value === "const" || tokens[q].value === "volatile")) {
        q -= 1;
      }
      if (q < s || LOCAL_DECL_PREFIX_KEYWORDS.has(tokens[q].value)) return;
    } else if (LOCAL_DECL_PREFIX_KEYWORDS.has(prev.value)) {
      return;
    }

    names.push(last.value);
  };

  let segStart = openIdx + 1;
  for (let i = openIdx + 1; i < closeIdx; i += 1) {
    const v = tokens[i].value;
    if (v === "(" || v === "[" || v === "{") {
      const c = getCloseIdx(tokens, i, delims);
      if (c > i && c < closeIdx) {
        i = c;
      }
      continue;
    }
    if (v === "<") {
      const afterTpl = canSkipTemplateAngle(tokens, i, closeIdx, tplCloses, delims);
      if (afterTpl > i) {
        i = afterTpl - 1;
      }
      continue;
    }
    if (v === ",") {
      processSegment(segStart, i);
      segStart = i + 1;
    }
  }
  processSegment(segStart, closeIdx);
  return names;
}

function extractTypedefDeclaratorName(tokens, s, e, delims, isFirstSegment) {
  let segStart = s;
  let segEnd = e;
  let firstSeg = isFirstSegment;
  while (segEnd > segStart) {
    let stripped = false;
    while (segEnd > segStart) {
      const last = tokens[segEnd - 1];
      if (
        last.value === "const" ||
        last.value === "volatile" ||
        last.value === "&" ||
        last.value === "&&" ||
        last.value === "noexcept"
      ) {
        segEnd -= 1;
        stripped = true;
        continue;
      }
      if (last.value === "]") {
        const openBr = getOpenIdx(tokens, segEnd - 1, segStart, delims);
        if (openBr >= segStart) {
          segEnd = openBr;
          stripped = true;
          continue;
        }
      }
      if (last.value === ")") {
        const openP = getOpenIdx(tokens, segEnd - 1, segStart, delims);
        if (openP > segStart && tokens[openP - 1]?.value === "noexcept") {
          segEnd = openP - 1;
          stripped = true;
          continue;
        }
      }
      break;
    }
    if (segEnd <= segStart) return null;

    const last = tokens[segEnd - 1];
    if (last.kind === "ident") {
      if (
        RVALUE_REF_PREV_KEYWORDS.has(last.value) ||
        LOCAL_DECL_PREFIX_KEYWORDS.has(last.value) ||
        NON_TYPE_VALUE_KEYWORDS.has(last.value) ||
        CONTROL_KEYWORDS.has(last.value)
      ) {
        return null;
      }
      return last.value;
    }

    if (last.value === ")") {
      const openP = getOpenIdx(tokens, segEnd - 1, segStart, delims);
      if (openP < segStart) return null;
      const firstInParen = tokens[openP + 1]?.value;
      let hasMemberPtr = false;
      for (let k = openP + 1; k < segEnd - 1; k += 1) {
        const v = tokens[k].value;
        if (v === "(" || v === "[" || v === "{") {
          const c = getCloseIdx(tokens, k, delims);
          if (c > k && c < segEnd - 1) k = c;
          continue;
        }
        if (v === "*" && tokens[k - 1]?.value === "::") {
          hasMemberPtr = true;
          break;
        }
      }
      const isPtrOrRefGroup =
        firstInParen === "*" || firstInParen === "&" || firstInParen === "&&" || hasMemberPtr;
      if (openP === segStart || isPtrOrRefGroup) {
        segStart = openP + 1;
        segEnd -= 1;
        firstSeg = false;
        continue;
      }
      const beforeOpen = tokens[openP - 1];
      if (
        beforeOpen.value === ")" ||
        beforeOpen.value === "]" ||
        (beforeOpen.kind === "ident" &&
          !RVALUE_REF_PREV_KEYWORDS.has(beforeOpen.value) &&
          !LOCAL_DECL_PREFIX_KEYWORDS.has(beforeOpen.value) &&
          (!firstSeg || openP - 1 > segStart))
      ) {
        segEnd = openP;
        continue;
      }
      segStart = openP + 1;
      segEnd -= 1;
      firstSeg = false;
      continue;
    }

    if (!stripped) break;
  }
  return null;
}

/**
 * Extract local type bindings (`using X = ...;`, `typedef ... X;`, `struct`/`class`/`enum`
 * definitions/forward-declarations) at statement start so inner types shadow outer values.
 */
function extractLocalTypeBindings(tokens, stmtStart, limitIdx, templateCloses, delims) {
  let i = stmtStart;
  while (i < limitIdx && tokens[i].value === "[" && tokens[i + 1]?.value === "[") {
    const c = getCloseIdx(tokens, i, delims);
    i = c >= i ? c + 1 : i + 1;
  }
  if (i >= limitIdx) return { bindings: [], typeBodyOpen: -1 };

  const first = tokens[i].value;
  if (first === "using") {
    const nameTok = tokens[i + 1];
    if (!nameTok || nameTok.kind !== "ident" || nameTok.value === "namespace") {
      return { bindings: [], typeBodyOpen: -1 };
    }
    let j = i + 2;
    while (j < limitIdx && tokens[j].value === "[" && tokens[j + 1]?.value === "[") {
      const c = getCloseIdx(tokens, j, delims);
      j = c >= j ? c + 1 : j + 1;
    }
    if (j >= limitIdx || tokens[j].value !== "=") {
      return { bindings: [], typeBodyOpen: -1 };
    }
    let end = j + 1;
    while (end < limitIdx) {
      const v = tokens[end].value;
      if (v === "(" || v === "[" || v === "{") {
        const c = getCloseIdx(tokens, end, delims);
        end = c >= end ? c + 1 : end + 1;
        continue;
      }
      if (v === ";" || v === "}") break;
      end += 1;
    }
    return {
      bindings: [{ name: nameTok.value, kind: "type", activeAfterIdx: end < limitIdx ? end : limitIdx - 1 }],
      typeBodyOpen: -1
    };
  }

  if (first === "typedef") {
    let end = i + 1;
    const segments = [];
    let segStart = i + 1;
    while (end < limitIdx) {
      const v = tokens[end].value;
      if (v === "(" || v === "[" || v === "{") {
        const c = getCloseIdx(tokens, end, delims);
        if (c > end && c < limitIdx) {
          end = c + 1;
          continue;
        }
        break;
      }
      if (v === "<") {
        const afterTpl = canSkipTemplateAngle(tokens, end, limitIdx, templateCloses, delims);
        if (afterTpl > end) {
          end = afterTpl;
          continue;
        }
      }
      if (v === ",") {
        segments.push([segStart, end]);
        segStart = end + 1;
      } else if (v === ";" || v === "}") {
        break;
      }
      end += 1;
    }
    segments.push([segStart, end]);
    const bindings = [];
    for (let segIdx = 0; segIdx < segments.length; segIdx += 1) {
      const [s, e] = segments[segIdx];
      const name = extractTypedefDeclaratorName(tokens, s, e, delims, segIdx === 0);
      if (name) {
        bindings.push({ name, kind: "type", activeAfterIdx: Math.max(stmtStart, e - 1) });
      }
    }
    return { bindings, typeBodyOpen: -1 };
  }

  if (TYPE_KEYWORDS.has(first)) {
    let k = i + 1;
    if (first === "enum" && (tokens[k]?.value === "class" || tokens[k]?.value === "struct")) {
      k += 1;
    }
    while (k < limitIdx && tokens[k].value === "[" && tokens[k + 1]?.value === "[") {
      const c = getCloseIdx(tokens, k, delims);
      k = c >= k ? c + 1 : k + 1;
    }
    if (k < limitIdx && tokens[k].kind === "ident") {
      const typeName = tokens[k].value;
      const next = tokens[k + 1]?.value;
      if (next === "{" || next === ":" || next === ";" || next === "final") {
        let m = k + 1;
        while (m < limitIdx && tokens[m].value !== "{" && tokens[m].value !== ";") {
          const v = tokens[m].value;
          if (v === "(" || v === "[") {
            const c = getCloseIdx(tokens, m, delims);
            m = c >= m ? c + 1 : m + 1;
            continue;
          }
          if (v === "<") {
            const afterTpl = templateCloses.get(m);
            if (afterTpl !== undefined && afterTpl <= limitIdx) {
              m = afterTpl;
              continue;
            }
          }
          m += 1;
        }
        return {
          bindings: [{ name: typeName, kind: "type", activeAfterIdx: k }],
          typeBodyOpen: m < limitIdx && tokens[m].value === "{" ? m : -1
        };
      }
    }
  }

  return { bindings: [], typeBodyOpen: -1 };
}

/**
 * Extract local variable bindings `{ name, kind: "value", activeAfterIdx }` from a
 * statement-start or condition-start declaration in O(1) over balanced initializers.
 */
function extractLocalDeclBindings(tokens, stmtStart, limitIdx, isKnownValueName, templateCloses, delims) {
  let i = stmtStart;
  while (i < limitIdx && tokens[i].value === "[" && tokens[i + 1]?.value === "[") {
    const c = getCloseIdx(tokens, i, delims);
    i = c >= i ? c + 1 : i + 1;
  }
  if (i >= limitIdx) return [];

  if (tokens[i].kind === "ident" && NON_DECL_STMT_KEYWORDS.has(tokens[i].value)) {
    return [];
  }

  let sawTypeSpecifier = false;
  while (i < limitIdx && tokens[i].kind === "ident" && LOCAL_DECL_PREFIX_KEYWORDS.has(tokens[i].value)) {
    sawTypeSpecifier = true;
    i += 1;
  }
  if (i >= limitIdx) return [];

  // Base type: `decltype(...)`, builtin type keywords, or qualified type name.
  if (tokens[i].value === "decltype" && tokens[i + 1]?.value === "(") {
    const c = getCloseIdx(tokens, i + 1, delims);
    i = c >= i + 1 ? c + 1 : i + 2;
  } else if (tokens[i].kind === "ident" && RVALUE_REF_PREV_KEYWORDS.has(tokens[i].value)) {
    sawTypeSpecifier = true;
    while (
      i < limitIdx &&
      tokens[i].kind === "ident" &&
      (RVALUE_REF_PREV_KEYWORDS.has(tokens[i].value) || LOCAL_DECL_PREFIX_KEYWORDS.has(tokens[i].value))
    ) {
      i += 1;
    }
  } else if (tokens[i].kind === "ident" || tokens[i].value === "::") {
    let qualified = false;
    if (tokens[i].value === "::") {
      qualified = true;
      i += 1;
    }
    if (i >= limitIdx || tokens[i].kind !== "ident") return [];
    const firstIdent = tokens[i].value;
    let hasTemplate = false;
    while (i < limitIdx) {
      if (tokens[i].value === "template" && tokens[i - 1]?.value === "::") {
        i += 1;
      }
      if (i >= limitIdx || tokens[i].kind !== "ident") return [];
      i += 1;
      if (i < limitIdx && tokens[i].value === "<") {
        const afterTpl = templateCloses.get(i);
        if (afterTpl === undefined) return [];
        hasTemplate = true;
        i = afterTpl;
      }
      if (i < limitIdx && tokens[i].value === "::") {
        qualified = true;
        i += 1;
        continue;
      }
      break;
    }
    if (!sawTypeSpecifier && !qualified && !hasTemplate && isKnownValueName(firstIdent, stmtStart)) {
      return [];
    }
  } else {
    return [];
  }

  while (i < limitIdx && (tokens[i].value === "const" || tokens[i].value === "volatile")) {
    i += 1;
  }

  const bindings = [];
  while (i < limitIdx) {
    while (
      i < limitIdx &&
      (tokens[i].value === "*" ||
        tokens[i].value === "&" ||
        tokens[i].value === "&&" ||
        tokens[i].value === "const" ||
        tokens[i].value === "volatile" ||
        tokens[i].value === "...")
    ) {
      i += 1;
    }
    if (i >= limitIdx) break;

    const declNames = [];
    let isStructuredBinding = false;
    // Structured binding: `auto [k, v] = ...` or `auto&& [k, v] : ...`
    if (tokens[i].value === "[") {
      const closeBr = getCloseIdx(tokens, i, delims);
      const afterBr = tokens[closeBr + 1]?.value;
      if (afterBr === "=" || afterBr === ":" || afterBr === "{" || afterBr === "(") {
        for (let k = i + 1; k < closeBr; k += 1) {
          if (tokens[k].kind === "ident") declNames.push(tokens[k].value);
        }
        isStructuredBinding = true;
        i = closeBr + 1;
      } else {
        break;
      }
    } else if (tokens[i].value === "(") {
      // Function-pointer declarator: `void (*fp)(...) = ...`
      const closeP = getCloseIdx(tokens, i, delims);
      if (closeP < limitIdx && tokens[closeP - 1]?.kind === "ident" && tokens[closeP - 2]?.value === "*") {
        declNames.push(tokens[closeP - 1].value);
        i = closeP + 1;
        if (i < limitIdx && tokens[i].value === "(") {
          const paramClose = getCloseIdx(tokens, i, delims);
          if (paramClose >= i && paramClose < limitIdx) {
            i = paramClose + 1;
          }
        }
      } else {
        break;
      }
    } else if (
      tokens[i].kind === "ident" &&
      !NON_DECL_STMT_KEYWORDS.has(tokens[i].value) &&
      !RVALUE_REF_PREV_KEYWORDS.has(tokens[i].value) &&
      !LOCAL_DECL_PREFIX_KEYWORDS.has(tokens[i].value)
    ) {
      const varName = tokens[i].value;
      let j = i + 1;
      while (j < limitIdx && tokens[j].value === "[") {
        const c = getCloseIdx(tokens, j, delims);
        j = c >= j ? c + 1 : j + 1;
      }
      const after = tokens[j]?.value;
      if (after === "=" || after === ";" || after === "," || after === "{" || after === "(" || after === ":") {
        declNames.push(varName);
        i = j;
      } else {
        break;
      }
    } else {
      break;
    }

    // Record the complete declarator end BEFORE skipping any `= initializer` / `(args)` / `{init}`
    // so ordinary variable bindings are active inside their own initializers per C++ point-of-declaration.
    const declaratorEndIdx = Math.max(stmtStart, i - 1);

    // Jump directly over balanced groups `(`, `[`, `{` in O(1) using precomputed `delims`.
    while (i < limitIdx) {
      const v = tokens[i].value;
      if (v === "(" || v === "[" || v === "{") {
        const c = getCloseIdx(tokens, i, delims);
        if (c < i || c >= limitIdx) {
          i = limitIdx;
          break;
        }
        i = c + 1;
        continue;
      }
      if (v === ")" || v === "]" || v === "}" || v === ";" || v === ":" || v === ",") {
        break;
      }
      i += 1;
    }

    const activeAfterIdx = isStructuredBinding ? Math.max(stmtStart, i - 1) : declaratorEndIdx;
    for (const name of declNames) {
      bindings.push({ name, kind: "value", activeAfterIdx });
    }

    if (tokens[i]?.value === ",") {
      i += 1;
      continue;
    }
    break;
  }

  return bindings;
}

function isFunctionPointerDeclaratorParen(tokens, closeParenIdx, minIdx, resolveBindingKind = null, delims = null) {
  if (tokens[closeParenIdx]?.value !== ")") return false;
  const openParen = getOpenIdx(tokens, closeParenIdx, minIdx, delims);
  if (openParen <= minIdx) return false;

  // Must be preceded by a return type (not `return`, `=`, `(`, binary `*`, etc.).
  const retLhs = analyzeLhsTypeBeforeAndAnd(tokens, openParen, minIdx, resolveBindingKind, delims);
  if (!retLhs.isTypeLike) return false;

  // Inside `(...)`: must be a pointer/reference-to-function declarator `(*)`, `(*f)`,
  // `(&f)`, `(&&)`, `(Scope::*mf)`, `(decltype(s)::*mf)`, never a C-style pointer cast `(int*)`.
  let k = openParen + 1;
  if (k >= closeParenIdx) return false;
  if (tokens[k].value === "::") k += 1;
  if (tokens[k]?.value === "*" || tokens[k]?.value === "&" || tokens[k]?.value === "&&") {
    return true;
  }
  while (k < closeParenIdx) {
    if (tokens[k].value === "decltype" && tokens[k + 1]?.value === "(") {
      const declClose = getCloseIdx(tokens, k + 1, delims);
      if (declClose <= k + 1 || declClose >= closeParenIdx) break;
      k = declClose + 1;
      if (k < closeParenIdx && tokens[k].value === "::") {
        k += 1;
        if (k < closeParenIdx && tokens[k].value === "*") {
          return true;
        }
        continue;
      }
      break;
    }
    if (tokens[k].kind === "ident") {
      k += 1;
      if (k < closeParenIdx && tokens[k].value === "<") {
        const afterTpl = skipTemplateArgs(tokens, k, closeParenIdx);
        if (afterTpl > k) k = afterTpl;
      }
      if (k < closeParenIdx && tokens[k].value === "::") {
        k += 1;
        if (k < closeParenIdx && tokens[k].value === "*") {
          return true;
        }
        continue;
      }
    }
    break;
  }
  return false;
}

function analyzeLhsTypeBeforeAndAnd(tokens, idx, minIdx, resolveBindingKind = null, delims = null) {
  let q = idx - 1;
  if (q < minIdx) return { isTypeLike: false, isExplicitType: false, beforeIdx: q };

  // Check nearest lexical binding for an unqualified identifier immediately before `&&`.
  if (resolveBindingKind && tokens[q].kind === "ident" && tokens[q - 1]?.value !== "::") {
    const bindingKind = resolveBindingKind(tokens[q].value, idx);
    if (bindingKind === "value") {
      return { isTypeLike: false, isExplicitType: false, beforeIdx: q };
    }
    if (bindingKind === "type") {
      let b = q - 1;
      while (b >= minIdx && tokens[b].kind === "ident" && TYPE_DECL_PREFIX_KEYWORDS.has(tokens[b].value)) {
        b -= 1;
      }
      return { isTypeLike: true, isExplicitType: true, beforeIdx: b };
    }
  }

  let isExplicitType = false;

  // Trailing pointer declarators and cv-qualifiers: `int*&&`, `T const&&`, `const T* volatile&&`
  while (q >= minIdx && (tokens[q].value === "*" || tokens[q].value === "const" || tokens[q].value === "volatile")) {
    isExplicitType = true;
    q -= 1;
  }
  if (q < minIdx) return { isTypeLike: false, isExplicitType: false, beforeIdx: q };

  // Known value before `*` (e.g. `a * (*p)(xs && ...)`) is binary multiplication, not a pointer type.
  if (
    isExplicitType &&
    resolveBindingKind &&
    tokens[q].kind === "ident" &&
    tokens[q - 1]?.value !== "::" &&
    resolveBindingKind(tokens[q].value, idx) === "value"
  ) {
    return { isTypeLike: false, isExplicitType: false, beforeIdx: q };
  }

  const tok = tokens[q];
  if (tok.value === ")") {
    const open = getOpenIdx(tokens, q, minIdx, delims);
    if (open > minIdx && tokens[open - 1]?.value === "decltype") {
      return { isTypeLike: true, isExplicitType: true, beforeIdx: open - 2 };
    }
    return { isTypeLike: false, isExplicitType: false, beforeIdx: q };
  }

  if (tok.value === ">" || tok.value === ">>" || tok.kind === "ident") {
    if (tok.kind === "ident" && NON_TYPE_VALUE_KEYWORDS.has(tok.value)) {
      return { isTypeLike: false, isExplicitType: false, beforeIdx: q };
    }
    if (tok.kind === "ident" && RVALUE_REF_PREV_KEYWORDS.has(tok.value)) {
      isExplicitType = true;
      q -= 1;
      while (
        q >= minIdx &&
        tokens[q].kind === "ident" &&
        (RVALUE_REF_PREV_KEYWORDS.has(tokens[q].value) || TYPE_DECL_PREFIX_KEYWORDS.has(tokens[q].value))
      ) {
        q -= 1;
      }
      return { isTypeLike: true, isExplicitType: true, beforeIdx: q };
    }

    let matchedName = false;
    while (q >= minIdx) {
      if (tokens[q].value === ">" || tokens[q].value === ">>") {
        const open = walkBackTemplateArgs(tokens, q, minIdx);
        if (open < 0) return { isTypeLike: false, isExplicitType: false, beforeIdx: q };
        q = open - 1;
        if (q < minIdx || tokens[q].kind !== "ident") {
          return { isTypeLike: false, isExplicitType: false, beforeIdx: q };
        }
      }
      if (tokens[q].kind === "ident") {
        matchedName = true;
        q -= 1;
        if (q >= minIdx && tokens[q].value === "template" && tokens[q - 1]?.value === "::") {
          q -= 1;
        }
        if (q >= minIdx && tokens[q].value === "::") {
          q -= 1;
          continue;
        }
        break;
      }
      break;
    }
    if (!matchedName) return { isTypeLike: false, isExplicitType: false, beforeIdx: q };

    while (q >= minIdx && tokens[q].kind === "ident" && TYPE_DECL_PREFIX_KEYWORDS.has(tokens[q].value)) {
      isExplicitType = true;
      q -= 1;
    }
    return { isTypeLike: true, isExplicitType, beforeIdx: q };
  }

  return { isTypeLike: false, isExplicitType: false, beforeIdx: q };
}

function isRvalueRefDeclarator(tokens, idx, minIdx, maxIdx, topParen, resolveBindingKind = null, delims = null) {
  const prev = tokens[idx - 1];
  const next = tokens[idx + 1];
  if (prev?.value === "operator") return true;
  if (!next) return true;

  // Distinguish C++17 fold expressions (`(args && ...)`, `(a && ... && b)`) from
  // rvalue-reference parameter/type packs (`Args&&... args`, `std::tuple<Args&&...>`).
  if (next.value === "...") {
    const afterDots = tokens[idx + 2]?.value;
    if (topParen && topParen.kind === "lambda-params" && !topParen.inDefaultArg) {
      return true;
    }
    if (afterDots === "&&") {
      return false;
    }
    const lhs = analyzeLhsTypeBeforeAndAnd(tokens, idx, minIdx, resolveBindingKind, delims);
    if (!lhs.isTypeLike) return false;
    if (lhs.isExplicitType) return true;
    if (afterDots === ")") {
      // `(args && ...)` is a unary right fold unless `(` belongs to a function type
      // like `void(Args&&...)` or a function-pointer declarator `void (*f)(Args&&...)`,
      // NEVER binary `*` (`return 2 * (args && ...);`) or C-style pointer cast `(int*)(xs && ...)`.
      const beforeTok = lhs.beforeIdx >= minIdx ? tokens[lhs.beforeIdx] : null;
      if (beforeTok?.value === "(") {
        const beforeParen = tokens[lhs.beforeIdx - 1];
        if (!beforeParen) return false;
        const isFnPtrParen =
          beforeParen.value === ")" &&
          isFunctionPointerDeclaratorParen(tokens, lhs.beforeIdx - 1, minIdx, resolveBindingKind, delims);
        if (beforeParen.kind !== "ident" && beforeParen.value !== ">" && !isFnPtrParen) {
          return false;
        }
        if (beforeParen.kind === "ident" && NON_TYPE_VALUE_KEYWORDS.has(beforeParen.value)) {
          return false;
        }
      } else {
        return false;
      }
    }
    return true;
  }

  if (NON_EXPR_AFTER_ANDAND.has(next.value)) return true;

  const lhs = analyzeLhsTypeBeforeAndAnd(tokens, idx, minIdx, resolveBindingKind, delims);
  if (!lhs.isTypeLike) return false;
  if (lhs.isExplicitType) return true;

  if (topParen) {
    if (topParen.kind === "catch" || topParen.kind === "range-for-decl") return true;
    if (topParen.kind === "lambda-params" && !topParen.inDefaultArg) return true;
  }

  const inParen = Boolean(topParen && topParen.kind !== "block");
  const beforeTok = lhs.beforeIdx >= minIdx ? tokens[lhs.beforeIdx] : null;
  const atStmtStart =
    !inParen &&
    (beforeTok === null || beforeTok.value === ";" || beforeTok.value === "{" || beforeTok.value === "}" || beforeTok.value === ":");
  const condKw = beforeTok?.value === "(" && lhs.beforeIdx > minIdx ? condKeywordBeforeParen(tokens, lhs.beforeIdx) : null;
  const atCondStart = Boolean(condKw);
  const atForInitStart = condKw === "for";

  if (!atStmtStart && !atCondStart) {
    return false;
  }

  if (next.value === "[") {
    const closeBracket = getCloseIdx(tokens, idx + 1, delims);
    const afterBracket = tokens[closeBracket + 1]?.value;
    return afterBracket === "=" || afterBracket === ":";
  }

  if (next.kind === "ident" && idx + 2 < maxIdx) {
    const afterName = tokens[idx + 2].value;
    if (afterName === "=") {
      return true;
    }
    if (afterName === "{") {
      const closeBrace = getCloseIdx(tokens, idx + 2, delims);
      const afterInit = tokens[closeBrace + 1]?.value;
      return afterInit === ";" || afterInit === "," || (atCondStart && afterInit === ")");
    }
    if (afterName === "(" && (atStmtStart || atForInitStart)) {
      const closeParen = getCloseIdx(tokens, idx + 2, delims);
      const afterInit = tokens[closeParen + 1]?.value;
      return afterInit === ";" || afterInit === ",";
    }
  }

  return false;
}

function skipIfHeader(tokens, ifIdx, limitIdx, delims) {
  let p = ifIdx + 1;
  if (tokens[p]?.value === "consteval") {
    return p + 1;
  }
  if ((tokens[p]?.value === "!" || tokens[p]?.value === "not") && tokens[p + 1]?.value === "consteval") {
    return p + 2;
  }
  if (tokens[p]?.value === "constexpr") {
    p += 1;
  }
  if (tokens[p]?.value === "(") {
    const c = delims.close(p);
    return c > p ? c + 1 : limitIdx;
  }
  return limitIdx;
}

function findStatementEnd(tokens, rootStartIdx, limitIdx, delims, cache) {
  if (cache.has(rootStartIdx)) return cache.get(rootStartIdx);
  const stack = [{ kind: "eval", startIdx: rootStartIdx }];
  let lastResult = limitIdx - 1;

  const completeFrame = (result) => {
    lastResult = result;
    while (stack.length > 0) {
      const parent = stack.at(-1);
      if (parent.kind === "if-then") {
        if (tokens[lastResult + 1]?.value === "else" && lastResult + 2 < limitIdx) {
          parent.kind = "passthrough";
          stack.push({ kind: "eval", startIdx: lastResult + 2 });
          return;
        }
        cache.set(parent.startIdx, lastResult);
        stack.pop();
        continue;
      }
      if (parent.kind === "passthrough") {
        cache.set(parent.startIdx, lastResult);
        stack.pop();
        continue;
      }
      if (parent.kind === "do-body") {
        let p = lastResult + 1;
        if (tokens[p]?.value === "while") {
          p += 1;
          if (tokens[p]?.value === "(") {
            const c = delims.close(p);
            if (c > p) p = c + 1;
          }
        }
        lastResult = tokens[p]?.value === ";" ? p : lastResult;
        cache.set(parent.startIdx, lastResult);
        stack.pop();
        continue;
      }
      if (parent.kind === "try-body") {
        let end = lastResult;
        while (tokens[end + 1]?.value === "catch") {
          let c = end + 2;
          if (tokens[c]?.value === "(") {
            const closeP = delims.close(c);
            c = closeP > c ? closeP + 1 : c + 1;
          }
          if (tokens[c]?.value !== "{") break;
          const closeB = delims.close(c);
          if (closeB <= c) break;
          end = closeB;
        }
        lastResult = end;
        cache.set(parent.startIdx, lastResult);
        stack.pop();
        continue;
      }
      break;
    }
  };

  while (stack.length > 0) {
    const frame = stack.at(-1);
    if (frame.kind !== "eval") break;
    const startIdx = frame.startIdx;
    if (cache.has(startIdx)) {
      stack.pop();
      completeFrame(cache.get(startIdx));
      continue;
    }
    let k = startIdx;
    while (k < limitIdx && tokens[k].value === "[" && tokens[k + 1]?.value === "[") {
      const c = delims.close(k);
      k = c >= k ? c + 1 : k + 1;
    }
    if (k >= limitIdx) {
      cache.set(startIdx, limitIdx - 1);
      stack.pop();
      completeFrame(limitIdx - 1);
      continue;
    }

    const v = tokens[k].value;
    if (v === "{") {
      const c = delims.close(k);
      const result = c >= k && c < limitIdx ? c : limitIdx - 1;
      cache.set(startIdx, result);
      stack.pop();
      completeFrame(result);
    } else if (v === "if") {
      const thenStart = skipIfHeader(tokens, k, limitIdx, delims);
      if (thenStart < limitIdx) {
        frame.kind = "if-then";
        stack.push({ kind: "eval", startIdx: thenStart });
      } else {
        cache.set(startIdx, limitIdx - 1);
        stack.pop();
        completeFrame(limitIdx - 1);
      }
    } else if (v === "for" || v === "while" || v === "switch") {
      const p = k + 1;
      const afterParen = tokens[p]?.value === "(" ? delims.close(p) + 1 : p;
      if (afterParen > p && afterParen < limitIdx) {
        frame.kind = "passthrough";
        stack.push({ kind: "eval", startIdx: afterParen });
      } else {
        cache.set(startIdx, limitIdx - 1);
        stack.pop();
        completeFrame(limitIdx - 1);
      }
    } else if (v === "do") {
      if (k + 1 < limitIdx) {
        frame.kind = "do-body";
        stack.push({ kind: "eval", startIdx: k + 1 });
      } else {
        cache.set(startIdx, limitIdx - 1);
        stack.pop();
        completeFrame(limitIdx - 1);
      }
    } else if (v === "try") {
      if (k + 1 < limitIdx) {
        frame.kind = "try-body";
        stack.push({ kind: "eval", startIdx: k + 1 });
      } else {
        cache.set(startIdx, limitIdx - 1);
        stack.pop();
        completeFrame(limitIdx - 1);
      }
    } else {
      let m = k;
      while (m < limitIdx) {
        const mv = tokens[m].value;
        if (mv === "(" || mv === "[" || mv === "{") {
          const c = delims.close(m);
          if (c < m || c >= limitIdx) {
            m = limitIdx - 1;
            break;
          }
          m = c + 1;
          continue;
        }
        if (mv === ";" || mv === "}") break;
        m += 1;
      }
      const result = Math.min(m, limitIdx - 1);
      cache.set(startIdx, result);
      stack.pop();
      completeFrame(result);
    }
  }

  return lastResult;
}

function functionMcCabeComplexity(tokens, startIdx, endIdx, initialValueNames = [], bodyOpenIdx = startIdx) {
  let branches = 0;
  const delims = computeDelimiterMaps(tokens, startIdx, endIdx);
  const templateCloses = computeTemplateCloses(tokens, startIdx, endIdx);
  const { paramOpens: lambdaParamOpens, bodyOpens: lambdaBodyOpens } = collectLambdaInfo(
    tokens,
    startIdx,
    endIdx,
    templateCloses,
    delims
  );
  const stmtEndCache = new Map();
  const typeBodyOpens = new Set();

  const bindingIndex = new Map();
  const makeScope = (kind, scopeEndIdx) => ({ kind, endIdx: scopeEndIdx, addedNames: [] });
  const pushBinding = (scope, name, kind, activeAfterIdx) => {
    let entries = bindingIndex.get(name);
    if (!entries) {
      entries = [];
      bindingIndex.set(name, entries);
    }
    entries.push({ kind, activeAfterIdx });
    scope.addedNames.push(name);
  };
  const popScope = () => {
    const popped = scopes.pop();
    for (let k = popped.addedNames.length - 1; k >= 0; k -= 1) {
      const entries = bindingIndex.get(popped.addedNames[k]);
      if (entries && entries.length > 0) entries.pop();
    }
    return popped;
  };

  const rootScope = makeScope("root", endIdx);
  for (const name of initialValueNames) {
    pushBinding(rootScope, name, "value", -1);
  }
  const scopes = [rootScope];
  const parenStack = [];
  let atStatementStart = bodyOpenIdx === startIdx;
  let ternaryDepth = 0;

  const resolveBindingKind = (name, atIdx) => {
    const entries = bindingIndex.get(name);
    if (!entries) return null;
    for (let e = entries.length - 1; e >= 0; e -= 1) {
      if (atIdx > entries[e].activeAfterIdx) {
        return entries[e].kind;
      }
    }
    return null;
  };
  const isKnownValueName = (name, atIdx) => resolveBindingKind(name, atIdx) === "value";

  for (let i = startIdx + 1; i < endIdx; i += 1) {
    while (scopes.length > 1 && scopes.at(-1).kind === "control" && i > scopes.at(-1).endIdx) {
      popScope();
    }

    const tok = tokens[i];
    const topParen = parenStack.at(-1);
    const inParen = Boolean(topParen && topParen.kind !== "block");

    if (tok.value === "{") {
      const lambdaInfo = lambdaBodyOpens.get(i);
      const isFunctionBody = i === bodyOpenIdx && bodyOpenIdx > startIdx;
      const isTypeBody = typeBodyOpens.has(i);
      const isStatementBlock =
        Boolean(lambdaInfo) ||
        isFunctionBody ||
        isTypeBody ||
        (!inParen && atStatementStart);

      if (isStatementBlock) {
        parenStack.push({ kind: "block", inDefaultArg: false, prevTernaryDepth: ternaryDepth });
        ternaryDepth = 0;
        const closeBrace = delims.close(i);
        const blockScope = makeScope("block", closeBrace >= i ? closeBrace : endIdx);
        if (lambdaInfo) {
          for (const capName of lambdaInfo.captureNames) {
            pushBinding(blockScope, capName, "value", i);
          }
          if (lambdaInfo.paramOpen >= 0 && lambdaInfo.paramClose > lambdaInfo.paramOpen) {
            for (const pName of extractParamNames(tokens, lambdaInfo.paramOpen, lambdaInfo.paramClose, templateCloses, delims)) {
              pushBinding(blockScope, pName, "value", i);
            }
          }
        }
        scopes.push(blockScope);
        atStatementStart = true;
      } else {
        parenStack.push({ kind: "braced-init", inDefaultArg: false, prevTernaryDepth: ternaryDepth });
        ternaryDepth = 0;
        atStatementStart = false;
      }
      continue;
    }

    if (tok.value === "}") {
      const closed = parenStack.at(-1);
      if (closed?.kind === "braced-init") {
        parenStack.pop();
        ternaryDepth = closed.prevTernaryDepth ?? 0;
        atStatementStart = false;
      } else {
        if (closed?.kind === "block") {
          parenStack.pop();
          ternaryDepth = closed.prevTernaryDepth ?? 0;
        }
        while (scopes.length > 1 && scopes.at(-1).kind === "control") {
          popScope();
        }
        if (scopes.length > 1 && scopes.at(-1).kind === "block") {
          popScope();
        }
        atStatementStart = true;
      }
      continue;
    }

    if (tok.value === "[") {
      const outerClose = delims.close(i);
      const isStmtAttrOuter =
        atStatementStart &&
        !inParen &&
        tokens[i + 1]?.value === "[" &&
        outerClose > i + 1 &&
        delims.close(i + 1) === outerClose - 1;
      parenStack.push({
        kind: "bracket",
        inDefaultArg: false,
        prevTernaryDepth: ternaryDepth,
        restoreStmtStart: isStmtAttrOuter
      });
      ternaryDepth = 0;
      atStatementStart = false;
      continue;
    }
    if (tok.value === "]") {
      if (parenStack.at(-1)?.kind === "bracket") {
        const closed = parenStack.pop();
        ternaryDepth = closed.prevTernaryDepth ?? 0;
        atStatementStart = closed.restoreStmtStart === true;
      } else {
        atStatementStart = false;
      }
      continue;
    }

    if (tok.value === "(") {
      const prev = tokens[i - 1];
      const condKw = condKeywordBeforeParen(tokens, i);
      const closeP = delims.close(i);
      const boundedClose = closeP > i ? Math.min(closeP, endIdx) : endIdx;
      let kind = "expr";
      let controlScope = null;
      let thenEnd = -1;

      if (prev?.value === "catch") {
        kind = "catch";
        const bodyEnd = findStatementEnd(tokens, boundedClose + 1, endIdx, delims, stmtEndCache);
        controlScope = makeScope("control", bodyEnd);
        for (const name of extractParamNames(tokens, i, boundedClose, templateCloses, delims)) {
          pushBinding(controlScope, name, "value", boundedClose);
        }
        scopes.push(controlScope);
      } else if (condKw === "for" && isRangeForParen(tokens, i, boundedClose, delims)) {
        kind = "range-for-decl";
        const bodyEnd = findStatementEnd(tokens, boundedClose + 1, endIdx, delims, stmtEndCache);
        controlScope = makeScope("control", bodyEnd);
        for (const b of extractLocalDeclBindings(tokens, i + 1, boundedClose, isKnownValueName, templateCloses, delims)) {
          pushBinding(controlScope, b.name, "value", boundedClose);
        }
        scopes.push(controlScope);
      } else if (lambdaParamOpens.has(i)) {
        kind = "lambda-params";
      } else if (condKw) {
        kind = "cond";
        thenEnd = findStatementEnd(tokens, boundedClose + 1, endIdx, delims, stmtEndCache);
        let bodyEnd = thenEnd;
        if (condKw === "if" && tokens[thenEnd + 1]?.value === "else") {
          bodyEnd = findStatementEnd(tokens, thenEnd + 2, endIdx, delims, stmtEndCache);
        }
        controlScope = makeScope("control", bodyEnd);
        const { bindings: initTypeBindings, typeBodyOpen } = extractLocalTypeBindings(
          tokens,
          i + 1,
          boundedClose,
          templateCloses,
          delims
        );
        if (typeBodyOpen >= 0) {
          typeBodyOpens.add(typeBodyOpen);
        }
        if (initTypeBindings.length > 0) {
          for (const b of initTypeBindings) {
            pushBinding(controlScope, b.name, b.kind, b.activeAfterIdx);
          }
        } else {
          for (const b of extractLocalDeclBindings(tokens, i + 1, boundedClose, isKnownValueName, templateCloses, delims)) {
            pushBinding(controlScope, b.name, b.kind, b.activeAfterIdx);
          }
        }
        scopes.push(controlScope);
      }

      parenStack.push({
        kind,
        condKw,
        closeIdx: boundedClose,
        controlScope,
        thenEnd,
        semiCount: 0,
        inDefaultArg: false,
        prevTernaryDepth: ternaryDepth
      });
      ternaryDepth = 0;
      atStatementStart = false;
      continue;
    }

    if (tok.value === ")") {
      const closed = parenStack.at(-1);
      if (closed && closed.kind !== "block" && closed.kind !== "braced-init" && closed.kind !== "bracket") {
        parenStack.pop();
        ternaryDepth = closed.prevTernaryDepth ?? 0;
        atStatementStart = closed.kind === "cond" || closed.kind === "range-for-decl" || closed.kind === "catch";
        if (closed.kind === "cond" && closed.condKw === "if" && closed.thenEnd >= i) {
          scopes.push(makeScope("control", closed.thenEnd));
        }
      } else {
        atStatementStart = false;
      }
      continue;
    }

    if (atStatementStart && !inParen && tok.value !== ";" && i >= bodyOpenIdx) {
      if (tok.kind === "ident" && (tok.value === "else" || tok.value === "do" || tok.value === "try")) {
        if (tok.value === "else") {
          const elseEnd = findStatementEnd(tokens, i + 1, endIdx, delims, stmtEndCache);
          scopes.push(makeScope("control", elseEnd));
        }
        atStatementStart = true;
        continue;
      }
      const { bindings: typeBindings, typeBodyOpen } = extractLocalTypeBindings(tokens, i, endIdx, templateCloses, delims);
      if (typeBodyOpen >= 0) {
        typeBodyOpens.add(typeBodyOpen);
      }
      if (typeBindings.length > 0) {
        const currentScope = scopes.at(-1);
        for (const b of typeBindings) pushBinding(currentScope, b.name, b.kind, b.activeAfterIdx);
      } else {
        const declared = extractLocalDeclBindings(tokens, i, endIdx, isKnownValueName, templateCloses, delims);
        if (declared.length > 0) {
          const currentScope = scopes.at(-1);
          for (const b of declared) pushBinding(currentScope, b.name, b.kind, b.activeAfterIdx);
        }
      }
      atStatementStart = false;
    }

    if (tok.value === ";") {
      if (!inParen) {
        atStatementStart = i >= bodyOpenIdx;
        ternaryDepth = 0;
      } else if (topParen?.kind === "cond" && topParen.controlScope) {
        topParen.semiCount += 1;
        if (topParen.semiCount === 1) {
          const nextDecls = extractLocalDeclBindings(
            tokens,
            i + 1,
            topParen.closeIdx,
            isKnownValueName,
            templateCloses,
            delims
          );
          for (const b of nextDecls) {
            pushBinding(topParen.controlScope, b.name, b.kind, b.activeAfterIdx);
          }
        }
      }
      continue;
    }

    if (tok.value === ":") {
      if (ternaryDepth > 0) {
        ternaryDepth -= 1;
      } else if (!inParen && i >= bodyOpenIdx) {
        atStatementStart = true;
      }
    }

    if (topParen) {
      if (topParen.kind === "range-for-decl" && tok.value === ":") {
        topParen.kind = "expr";
      } else if (topParen.kind === "lambda-params") {
        if (tok.value === "=") topParen.inDefaultArg = true;
        else if (tok.value === ",") topParen.inDefaultArg = false;
      }
    }

    if (tok.kind === "ident") {
      if (tok.value === "else" || tok.value === "do" || tok.value === "try") {
        if (!inParen) {
          if (tok.value === "else") {
            const elseEnd = findStatementEnd(tokens, i + 1, endIdx, delims, stmtEndCache);
            scopes.push(makeScope("control", elseEnd));
          }
          atStatementStart = true;
        }
      } else if (
        tok.value === "consteval" &&
        !inParen &&
        (tokens[i - 1]?.value === "if" ||
          ((tokens[i - 1]?.value === "!" || tokens[i - 1]?.value === "not") && tokens[i - 2]?.value === "if"))
      ) {
        const thenEnd = findStatementEnd(tokens, i + 1, endIdx, delims, stmtEndCache);
        scopes.push(makeScope("control", thenEnd));
        atStatementStart = true;
      }
      if (DECISION_KEYWORDS.has(tok.value) || tok.value === "and" || tok.value === "or") {
        branches += 1;
      }
    } else if (tok.value === "?") {
      ternaryDepth += 1;
      branches += 1;
    } else if (tok.value === "||") {
      branches += 1;
    } else if (tok.value === "&&") {
      if (!isRvalueRefDeclarator(tokens, i, startIdx + 1, endIdx, topParen, resolveBindingKind, delims)) {
        branches += 1;
      }
    }
  }
  return branches + 1;
}

/**
 * Extract top-level C/C++ functions and methods in `source` (excluding nested
 * lambdas, which roll into their enclosing function) with `{ name, file, absFile,
 * line, endLine, complexity }`.
 */
export function functionsInCppSource(source, relFile, absFile = relFile) {
  const tokens = tokenizeCpp(source);
  const rawEntries = [];
  const scopeStack = [{ kind: "file", stmtStart: 0 }];
  let parenDepth = 0;
  let bracketDepth = 0;

  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    const top = scopeStack.at(-1);

    if (tok.value === "(") {
      parenDepth += 1;
      continue;
    }
    if (tok.value === ")") {
      parenDepth = Math.max(0, parenDepth - 1);
      continue;
    }
    if (tok.value === "[") {
      bracketDepth += 1;
      continue;
    }
    if (tok.value === "]") {
      bracketDepth = Math.max(0, bracketDepth - 1);
      continue;
    }

    if (parenDepth > 0 || bracketDepth > 0) {
      continue;
    }

    if (top.kind === "function" || top.kind === "block") {
      if (tok.value === "{") {
        scopeStack.push({ kind: "block", stmtStart: i + 1 });
      } else if (tok.value === "}") {
        const popped = scopeStack.pop();
        if (popped.kind === "function") {
          let finalEndIdx = i;
          // Extend function-try-blocks across attached `catch (...) { ... }` handlers.
          if (popped.isFunctionTry) {
            while (tokens[finalEndIdx + 1]?.value === "catch") {
              let c = finalEndIdx + 2;
              if (tokens[c]?.value === "(") {
                c = skipBalanced(tokens, c, "(", ")");
              }
              if (tokens[c]?.value !== "{") {
                break;
              }
              finalEndIdx = matchingClose(tokens, c, "{", "}");
            }
            i = finalEndIdx;
          }
          const endLine = tokens[finalEndIdx].line;
          rawEntries.push({
            name: popped.name,
            file: relFile,
            absFile,
            line: popped.line,
            endLine,
            complexity: functionMcCabeComplexity(tokens, popped.countStartIdx, finalEndIdx, popped.paramNames, popped.bodyOpenIdx)
          });
          scopeStack.at(-1).stmtStart = i + 1;
        } else if (scopeStack.at(-1).kind !== "function" && scopeStack.at(-1).kind !== "block") {
          scopeStack.at(-1).stmtStart = i + 1;
        }
      }
      continue;
    }

    // Declaration scope (`file`, `namespace`, `extern`, or `class`/`struct` definition).
    if (tok.value === ";") {
      top.stmtStart = i + 1;
      continue;
    }
    if (tok.value === ":") {
      // Reset access specifier labels (`public:`, `protected:`, `private:`, `signals:`, `public slots:`).
      const len = i - top.stmtStart;
      if (
        (len === 1 && ACCESS_LABELS.has(tokens[top.stmtStart].value)) ||
        (len === 2 && ACCESS_LABELS.has(tokens[top.stmtStart].value) && ACCESS_LABELS.has(tokens[top.stmtStart + 1].value))
      ) {
        top.stmtStart = i + 1;
      }
      continue;
    }
    if (tok.value === "}") {
      if (scopeStack.length > 1) {
        scopeStack.pop();
        scopeStack.at(-1).stmtStart = i + 1;
      } else {
        top.stmtStart = i + 1;
      }
      continue;
    }
    if (tok.value === "{") {
      if (isConstraintRequiresBrace(tokens, top.stmtStart, i)) {
        i = matchingClose(tokens, i, "{", "}");
        continue;
      }
      const header = parseFunctionHeader(tokens, top.stmtStart, i);
      if (header) {
        if (header.hasCtorInit && tokens[i - 1]?.value !== "try" && isCtorInitializerBrace(tokens, i)) {
          i = matchingClose(tokens, i, "{", "}");
          continue;
        }
        scopeStack.push({
          kind: "function",
          name: header.name,
          line: header.line,
          isFunctionTry: header.isFunctionTry,
          countStartIdx: header.ctorInitIdx >= 0 ? header.ctorInitIdx : i,
          bodyOpenIdx: i,
          paramNames: extractParamNames(tokens, header.paramOpen, header.paramClose)
        });
        continue;
      }
      // Namespace, extern, class/struct/union/enum, or variable brace initializer.
      scopeStack.push({ kind: "declaration", stmtStart: i + 1 });
    }
  }

  rawEntries.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
  const usedNames = new Map();
  return rawEntries.map((entry) => {
    const count = (usedNames.get(entry.name) ?? 0) + 1;
    usedNames.set(entry.name, count);
    return {
      ...entry,
      name: count === 1 ? entry.name : `${entry.name}#${count}`
    };
  });
}
