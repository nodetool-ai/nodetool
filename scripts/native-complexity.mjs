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
    isFunctionTry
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

function isRangeForParen(tokens, openIdx, limitIdx) {
  let depth = 0;
  for (let i = openIdx + 1; i < limitIdx; i += 1) {
    const val = tokens[i].value;
    if (val === "(" || val === "[" || val === "{") depth += 1;
    else if (val === ")" || val === "]" || val === "}") {
      if (depth === 0) return false;
      depth -= 1;
    } else if (depth === 0) {
      if (val === ";" || val === "?") return false;
      if (val === ":") return true;
    }
  }
  return false;
}

/**
 * Collect the token indices of all lambda parameter-list `(` tokens inside
 * `(startIdx, endIdx)` in a single linear forward pass, covering both `[...](`
 * and C++20 generic `[...]<...>(`, avoiding O(n^2) backward scans on `> (`.
 */
function collectLambdaParamOpens(tokens, startIdx, endIdx) {
  const opens = new Set();
  const bracketStack = [];
  for (let i = startIdx + 1; i < endIdx; i += 1) {
    const val = tokens[i].value;
    if (val === "[") {
      bracketStack.push(i);
      continue;
    }
    if (val === "]") {
      const openBracket = bracketStack.pop();
      if (openBracket === undefined) continue;
      const beforeBracket = tokens[openBracket - 1];
      // `arr[i](...)` and `fn()[0](...)` have an identifier, `)`, or `]` immediately before `[`.
      if (beforeBracket && (beforeBracket.kind === "ident" || beforeBracket.value === ")" || beforeBracket.value === "]")) {
        continue;
      }
      const next = tokens[i + 1];
      if (!next) continue;
      if (next.value === "(") {
        opens.add(i + 1);
      } else if (next.value === "<") {
        const afterTpl = skipTemplateArgs(tokens, i + 1, endIdx);
        if (afterTpl > i + 1 && tokens[afterTpl]?.value === "(") {
          opens.add(afterTpl);
        }
      }
    }
  }
  return opens;
}

function analyzeLhsTypeBeforeAndAnd(tokens, idx, minIdx) {
  let q = idx - 1;
  if (q < minIdx) return { isTypeLike: false, isExplicitType: false, beforeIdx: q };

  let isExplicitType = false;

  // Trailing cv-qualifiers: `T const&&`
  while (q >= minIdx && (tokens[q].value === "const" || tokens[q].value === "volatile")) {
    isExplicitType = true;
    q -= 1;
  }
  if (q < minIdx) return { isTypeLike: false, isExplicitType: false, beforeIdx: q };

  const tok = tokens[q];
  if (tok.value === ")") {
    const open = matchingOpen(tokens, q, "(", ")", minIdx);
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

function isRvalueRefDeclarator(tokens, idx, minIdx, maxIdx, topParen) {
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
    const lhs = analyzeLhsTypeBeforeAndAnd(tokens, idx, minIdx);
    if (!lhs.isTypeLike) return false;
    if (lhs.isExplicitType) return true;
    if (afterDots === ")") {
      // `(args && ...)` is a unary right fold unless `(` belongs to a function type like `void(Args&&...)`.
      const beforeTok = lhs.beforeIdx >= minIdx ? tokens[lhs.beforeIdx] : null;
      if (beforeTok?.value === "(") {
        const beforeParen = tokens[lhs.beforeIdx - 1];
        if (!beforeParen || (beforeParen.kind !== "ident" && beforeParen.value !== ">" && beforeParen.value !== "*")) {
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

  const lhs = analyzeLhsTypeBeforeAndAnd(tokens, idx, minIdx);
  if (!lhs.isTypeLike) return false;
  if (lhs.isExplicitType) return true;

  if (topParen) {
    if (topParen.kind === "catch" || topParen.kind === "range-for-decl") return true;
    if (topParen.kind === "lambda-params" && !topParen.inDefaultArg) return true;
  }

  const beforeTok = lhs.beforeIdx >= minIdx ? tokens[lhs.beforeIdx] : null;
  const atStmtStart =
    !topParen && (beforeTok === null || beforeTok.value === ";" || beforeTok.value === "{" || beforeTok.value === "}");
  const atCondStart =
    beforeTok?.value === "(" &&
    lhs.beforeIdx > minIdx &&
    COND_DECL_KEYWORDS.has(tokens[lhs.beforeIdx - 1]?.value);
  const atForInitStart = atCondStart && tokens[lhs.beforeIdx - 1]?.value === "for";

  if (!atStmtStart && !atCondStart) {
    return false;
  }

  if (next.value === "[") {
    const closeBracket = matchingClose(tokens, idx + 1, "[", "]");
    const afterBracket = tokens[closeBracket + 1]?.value;
    return afterBracket === "=" || afterBracket === ":";
  }

  if (next.kind === "ident" && idx + 2 < maxIdx) {
    const afterName = tokens[idx + 2].value;
    if (afterName === "=") {
      return true;
    }
    if (afterName === "{") {
      const closeBrace = matchingClose(tokens, idx + 2, "{", "}");
      const afterInit = tokens[closeBrace + 1]?.value;
      return afterInit === ";" || afterInit === "," || (atCondStart && afterInit === ")");
    }
    if (afterName === "(" && (atStmtStart || atForInitStart)) {
      const closeParen = matchingClose(tokens, idx + 2, "(", ")");
      const afterInit = tokens[closeParen + 1]?.value;
      return afterInit === ";" || afterInit === ",";
    }
  }

  return false;
}

function functionMcCabeComplexity(tokens, startIdx, endIdx) {
  let branches = 0;
  const parenStack = [];
  const lambdaParamOpens = collectLambdaParamOpens(tokens, startIdx, endIdx);
  for (let i = startIdx + 1; i < endIdx; i += 1) {
    const tok = tokens[i];
    if (tok.value === "(") {
      const prev = tokens[i - 1];
      let kind = "expr";
      if (prev?.value === "catch") {
        kind = "catch";
      } else if (prev?.value === "for" && isRangeForParen(tokens, i, endIdx)) {
        kind = "range-for-decl";
      } else if (lambdaParamOpens.has(i)) {
        kind = "lambda-params";
      }
      parenStack.push({ kind, inDefaultArg: false });
      continue;
    }
    if (tok.value === ")") {
      parenStack.pop();
      continue;
    }
    const topParen = parenStack.at(-1);
    if (topParen) {
      if (topParen.kind === "range-for-decl" && tok.value === ":") {
        topParen.kind = "expr";
      } else if (topParen.kind === "lambda-params") {
        if (tok.value === "=") topParen.inDefaultArg = true;
        else if (tok.value === ",") topParen.inDefaultArg = false;
      }
    }
    if (tok.kind === "ident") {
      if (DECISION_KEYWORDS.has(tok.value) || tok.value === "and" || tok.value === "or") {
        branches += 1;
      }
    } else if (tok.value === "?" || tok.value === "||") {
      branches += 1;
    } else if (tok.value === "&&") {
      if (!isRvalueRefDeclarator(tokens, i, startIdx + 1, endIdx, topParen)) {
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
            complexity: functionMcCabeComplexity(tokens, popped.countStartIdx, finalEndIdx)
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
          countStartIdx: header.ctorInitIdx >= 0 ? header.ctorInitIdx : i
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
