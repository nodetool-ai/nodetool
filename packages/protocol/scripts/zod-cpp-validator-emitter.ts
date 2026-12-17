/**
 * Emits Qt-free C++20 strict validators (`nlohmann::json` -> `ValidationResult`)
 * directly from Zod v4 schemas, mirroring `generate-schema-checks.ts` semantics
 * (defaults, unknown key stripping/rejection, refinements, transforms, and Zod 4
 * issue paths/codes/messages).
 */

import * as applicationRules from "../src/schema-rules/applications.js";
import * as commonRules from "../src/schema-rules/common.js";
import * as jsScriptRules from "../src/schema-rules/js-scripts.js";
import * as productionRules from "../src/schema-rules/production.js";
import * as storyboardRules from "../src/schema-rules/storyboards.js";
import * as timelineRules from "../src/schema-rules/timeline.js";
import { ruleOf } from "../src/schema-rules/registry.js";
import { cppStringLiteral, formatDouble } from "./zod-cpp-ir.js";

interface Def {
  type?: string;
  check?: string;
  checks?: Schema[];
  error?: unknown;
  abort?: boolean;
  when?: unknown;
  value?: unknown;
  inclusive?: boolean;
  format?: string;
  minimum?: number;
  maximum?: number;
  length?: number;
  pattern?: unknown;
  tx?: unknown;
  params?: unknown;
  fn?: (...args: unknown[]) => unknown;
  path?: PropertyKey[];
  coerce?: boolean;
  values?: unknown[];
  innerType?: Schema;
  defaultValue?: unknown;
  element?: Schema;
  shape?: Record<string, Schema>;
  catchall?: Schema;
  keyType?: Schema;
  valueType?: Schema;
  mode?: string;
  items?: Schema[];
  rest?: Schema;
  options?: Schema[];
  discriminator?: string;
  unionFallback?: boolean;
  left?: Schema;
  right?: Schema;
  in?: Schema;
  out?: Schema;
  transform?: (...args: unknown[]) => unknown;
}

interface ZodInternals {
  def: Def;
  traits?: ReadonlySet<string>;
  innerType?: Schema;
  values?: ReadonlySet<unknown>;
  optin?: string;
  optout?: string;
  propValues?: Record<string, ReadonlySet<unknown>>;
}

type Schema = { _zod: ZodInternals };

const RULE_MODULES: Record<string, Record<string, unknown>> = {
  applications: applicationRules,
  common: commonRules,
  "js-scripts": jsScriptRules,
  production: productionRules,
  storyboards: storyboardRules,
  timeline: timelineRules
};

const FACTORIES = new Map<unknown, { file: string; name: string }>();
for (const [file, mod] of Object.entries(RULE_MODULES)) {
  for (const [name, value] of Object.entries(mod)) {
    if (typeof value === "function") FACTORIES.set(value, { file, name });
  }
}

const LENGTH_WHEN =
  /^\(payload\) => \{\s*const val = payload\.value;\s*return !util\.nullish\(val\) && val\.length !== undefined;\s*\}$/;

const OVERWRITES: Record<string, string> = {
  "(input) => input.trim()": "detail::trimJsString",
  "(input) => input.toLowerCase()": "detail::toLowerAscii",
  "(input) => input.toUpperCase()": "detail::toUpperAscii"
};

const NUMBER_FORMAT_RANGES: Record<string, [number, number]> = {
  safeint: [Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER],
  int32: [-2147483648, 2147483647],
  uint32: [0, 4294967295],
  float32: [-3.4028234663852886e38, 3.4028234663852886e38],
  float64: [-Number.MAX_VALUE, Number.MAX_VALUE]
};

const PASS_THROUGH = new Set(["optional", "nullable", "default", "lazy"]);

export interface ValidatorEmitOptions {
  headerFileName: string;
  namespaceName: string;
  sourceLabel: string;
  regenerateCommand: string;
}

export interface GeneratedValidatorCppFiles {
  header: string;
  source: string;
}

function cppNum(value: number): string {
  if (!Number.isFinite(value)) {
    throw new Error(`Non-finite numeric constant in schema: ${value}`);
  }
  if (Number.isInteger(value) && Math.abs(value) <= 9007199254740991) {
    return `${value}.0`;
  }
  return formatDouble(value);
}

function cppJsonLiteral(value: unknown, path: string): string {
  if (value === null) return "nlohmann::json(nullptr)";
  switch (typeof value) {
    case "boolean":
      return `nlohmann::json(${value ? "true" : "false"})`;
    case "number":
      if (Number.isInteger(value) && Math.abs(value) <= 9007199254740991) {
        return `nlohmann::json(static_cast<std::int64_t>(${value}LL))`;
      }
      return `nlohmann::json(${formatDouble(value)})`;
    case "string":
      return `nlohmann::json(${cppStringLiteral(value)})`;
    case "object": {
      if (Array.isArray(value)) {
        if (value.length === 0) return "nlohmann::json::array()";
        return `nlohmann::json::array({${value.map((item) => cppJsonLiteral(item, path)).join(", ")}})`;
      }
      const entries = Object.entries(value as Record<string, unknown>);
      if (entries.length === 0) return "nlohmann::json::object()";
      const pairs = entries.map(([k, v]) => `{${cppStringLiteral(k)}, ${cppJsonLiteral(v, path)}}`);
      return `nlohmann::json::object({${pairs.join(", ")}})`;
    }
    default:
      throw new Error(`Unsupported JSON literal of type ${typeof value} at ${path}`);
  }
}

function cppPathList(segments: readonly PropertyKey[]): string {
  if (segments.length === 0) return "{}";
  return `{${segments
    .map((s) => (typeof s === "number" ? `static_cast<std::int64_t>(${s}LL)` : `std::string(${cppStringLiteral(String(s))})`))
    .join(", ")}}`;
}

function cppStringVec(values: readonly string[]): string {
  if (values.length === 0) return "std::vector<std::string>{}";
  return `std::vector<std::string>{${values.map((v) => cppStringLiteral(v)).join(", ")}}`;
}

function cppRuleCallArgs(args: readonly unknown[], path: string): string[] {
  return args.map((arg) => {
    if (typeof arg === "number") return cppNum(arg);
    if (typeof arg === "string") return cppStringLiteral(arg);
    if (Array.isArray(arg) && arg.every((item) => typeof item === "string")) {
      return cppStringVec(arg as string[]);
    }
    throw new Error(`Unsupported schema rule argument ${JSON.stringify(arg)} at ${path}`);
  });
}

class CppValidatorEmitter {
  private readonly decls: string[] = [];
  private readonly defs: string[] = [];
  private readonly names = new Map<Schema, string>();
  private readonly constDecls: string[] = [];
  private readonly constMap = new Map<string, string>();
  private tmp = 0;

  private next(prefix: string): string {
    return `${prefix}${this.tmp++}`;
  }

  private constant(type: string, expr: string, prefix = "kC"): string {
    const key = `${type}::${expr}`;
    const existing = this.constMap.get(key);
    if (existing) return existing;
    const name = `${prefix}${this.constMap.size}`;
    this.constMap.set(key, name);
    this.constDecls.push(`static const ${type}& ${name}() { static const ${type} value = ${expr}; return value; }`);
    return name;
  }

  private errorLambda(error: unknown, path: string): string | null {
    if (error === undefined) return null;
    if (typeof error !== "function") {
      throw new Error(`Unsupported non-function error at ${path}`);
    }
    const ref = ruleOf(error);
    if (ref) {
      const where = FACTORIES.get(ref.factory);
      if (!where) throw new Error(`Error rule outside schema-rules at ${path}`);
      const argStrs = cppRuleCallArgs(ref.args, path);
      return `[](const RawIssue& iss) -> std::optional<std::string> { return rules::${where.name}(${[...argStrs, "iss"].join(", ")}); }`;
    }
    if (error.length !== 0) {
      throw new Error(`Unsupported dynamic error function at ${path}`);
    }
    const result = (error as () => unknown)();
    if (typeof result === "string") {
      return `[](const RawIssue&) -> std::optional<std::string> { return std::string(${cppStringLiteral(result)}); }`;
    }
    if (result && typeof result === "object" && typeof (result as { message?: unknown }).message === "string") {
      const msg = (result as { message: string }).message;
      return `[](const RawIssue&) -> std::optional<std::string> { return std::string(${cppStringLiteral(msg)}); }`;
    }
    throw new Error(`Unsupported error function result at ${path}`);
  }

  private pushIssue(lines: string[], fields: Record<string, string>, errFn: string | null): void {
    const varName = this.next("ri");
    lines.push(`{ RawIssue ${varName};`);
    for (const [k, v] of Object.entries(fields)) {
      lines.push(`  ${varName}.${k} = ${v};`);
    }
    if (errFn) {
      lines.push(`  ${varName}.customMessage = ${errFn};`);
    }
    lines.push(`  iss.push_back(std::move(${varName})); }`);
  }

  private reachesPipe(schema: Schema): boolean {
    const d: Def = schema._zod.def;
    if (d.type === "pipe") return true;
    if (d.type === "lazy" && schema._zod.innerType) return this.reachesPipe(schema._zod.innerType);
    if (d.type && PASS_THROUGH.has(d.type) && d.innerType) return this.reachesPipe(d.innerType);
    return false;
  }

  private fallback(schema: Schema, path: string): boolean {
    const d: Def = schema._zod.def;
    if (d.type === "transform") return true;
    if (d.type === "pipe" && d.in) return this.fallback(d.in, path);
    if (d.type === "lazy" && schema._zod.innerType) return this.fallback(schema._zod.innerType, path);
    if ((d.type === "optional" || d.type === "nullable" || d.type === "default") && d.innerType) {
      if (!this.fallback(d.innerType, path)) return false;
      throw new Error(`Unsupported optional/nullable/default around transform at ${path}`);
    }
    return false;
  }

  private emitChecks(schema: Schema, x: string, from: string, path: string): string[] {
    const list: Schema[] = [
      ...(schema._zod.traits?.has("$ZodCheck") ? [schema] : []),
      ...(schema._zod.def.checks ?? [])
    ];
    if (list.length === 0) return [];
    if (this.reachesPipe(schema)) {
      throw new Error(`Unsupported checks on a pipe at ${path}`);
    }

    const lines: string[] = [];
    const ab = this.next("ab");
    let usesAb = false;
    const bodyLines: string[] = [];

    list.forEach((check, index) => {
      const cd: Def = check._zod.def;
      const last = index === list.length - 1;
      const checkLines = this.emitCheckBody(check, x, `${path}.${cd.check}`);
      const c = this.next("c");

      if (cd.when) {
        if (!LENGTH_WHEN.test(String(cd.when))) {
          throw new Error(`Unsupported check "${cd.check}" with custom when at ${path}`);
        }
        bodyLines.push(
          `if (!detail::explicitlyAborted(iss, ${from}) && ${x}.has_value() && (${x}->is_string() || ${x}->is_array())) {`
        );
        if (!last) bodyLines.push(`  const std::size_t ${c} = iss.size();`);
        bodyLines.push(...checkLines.map((l) => `  ${l}`));
        if (!last) {
          usesAb = true;
          bodyLines.push(`  if (!${ab} && iss.size() > ${c}) ${ab} = detail::aborted(iss, ${c});`);
        }
        bodyLines.push("}");
      } else {
        usesAb = true;
        bodyLines.push(`if (!${ab}) {`);
        if (!last) bodyLines.push(`  const std::size_t ${c} = iss.size();`);
        bodyLines.push(...checkLines.map((l) => `  ${l}`));
        if (!last) {
          bodyLines.push(`  if (!${ab} && iss.size() > ${c}) ${ab} = detail::aborted(iss, ${c});`);
        }
        bodyLines.push("}");
      }
    });

    if (usesAb) {
      lines.push(`bool ${ab} = detail::aborted(iss, ${from});`);
    }
    lines.push(...bodyLines);
    return lines;
  }

  private emitCheckBody(check: Schema, x: string, path: string): string[] {
    const cd: Def = check._zod.def;
    const cont = cd.abort ? "false" : "true";
    const errFn = this.errorLambda(cd.error, path);
    const lines: string[] = [];

    switch (cd.check) {
      case "greater_than":
      case "less_than": {
        if (typeof cd.value !== "number") {
          throw new Error(`Unsupported ${cd.check} on ${typeof cd.value} at ${path}`);
        }
        const big = cd.check === "less_than";
        const op = big ? (cd.inclusive ? "<=" : "<") : cd.inclusive ? ">=" : ">";
        const boundField = big ? "maximum" : "minimum";
        const numVar = this.next("num");
        lines.push(`if (const auto ${numVar} = detail::finiteNumber(${x}); !${numVar}.has_value() || !(*${numVar} ${op} ${cppNum(cd.value)})) {`);
        this.pushIssue(
          lines,
          {
            code: cppStringLiteral(big ? "too_big" : "too_small"),
            origin: '"number"',
            [boundField]: cppNum(cd.value),
            inclusive: cd.inclusive ? "true" : "false",
            input: x,
            continueFlag: cont
          },
          errFn
        );
        lines.push("}");
        return lines;
      }
      case "number_format": {
        const range = NUMBER_FORMAT_RANGES[cd.format ?? "float64"];
        if (!range) throw new Error(`Unsupported number format ${cd.format} at ${path}`);
        const [minVal, maxVal] = range;
        const isInt = String(cd.format).includes("int");
        const numVar = this.next("num");
        lines.push(`if (const auto ${numVar} = detail::finiteNumber(${x}); ${numVar}.has_value()) {`);
        if (isInt) {
          lines.push(`  if (!detail::isJsInteger(${x})) {`);
          this.pushIssue(
            lines,
            {
              code: '"invalid_type"',
              expected: '"int"',
              format: cppStringLiteral(String(cd.format)),
              input: x,
              continueFlag: "false"
            },
            errFn
          );
          lines.push(`  } else if (!detail::isJsSafeInteger(${x})) {`);
          lines.push(`    if (*${numVar} > 0.0) {`);
          this.pushIssue(
            lines,
            {
              code: '"too_big"',
              origin: '"int"',
              maximum: "9007199254740991.0",
              inclusive: "true",
              note: '"Integers must be within the safe integer range."',
              input: x,
              continueFlag: cont
            },
            errFn
          );
          lines.push("    } else {");
          this.pushIssue(
            lines,
            {
              code: '"too_small"',
              origin: '"int"',
              minimum: "-9007199254740991.0",
              inclusive: "true",
              note: '"Integers must be within the safe integer range."',
              input: x,
              continueFlag: cont
            },
            errFn
          );
          lines.push("    }");
          lines.push("  } else {");
        }
        lines.push(`    if (*${numVar} < ${cppNum(minVal)}) {`);
        this.pushIssue(
          lines,
          {
            code: '"too_small"',
            origin: '"number"',
            minimum: cppNum(minVal),
            inclusive: "true",
            input: x,
            continueFlag: cont
          },
          errFn
        );
        lines.push("    }");
        lines.push(`    if (*${numVar} > ${cppNum(maxVal)}) {`);
        this.pushIssue(
          lines,
          {
            code: '"too_big"',
            origin: '"number"',
            maximum: cppNum(maxVal),
            inclusive: "true",
            input: x,
            continueFlag: cont
          },
          errFn
        );
        lines.push("    }");
        if (isInt) lines.push("  }");
        lines.push("}");
        return lines;
      }
      case "min_length": {
        const lenVar = this.next("len");
        lines.push(
          `const std::size_t ${lenVar} = (${x}.has_value() && ${x}->is_string()) ? detail::utf16Length(${x}->get_ref<const std::string&>()) : ((${x}.has_value() && ${x}->is_array()) ? ${x}->size() : 0U);`
        );
        lines.push(`if (${lenVar} < ${cd.minimum}U) {`);
        this.pushIssue(
          lines,
          {
            code: '"too_small"',
            origin: `detail::lengthOrigin(${x})`,
            minimum: cppNum(cd.minimum!),
            inclusive: "true",
            input: x,
            continueFlag: cont
          },
          errFn
        );
        lines.push("}");
        return lines;
      }
      case "max_length": {
        const lenVar = this.next("len");
        lines.push(
          `const std::size_t ${lenVar} = (${x}.has_value() && ${x}->is_string()) ? detail::utf16Length(${x}->get_ref<const std::string&>()) : ((${x}.has_value() && ${x}->is_array()) ? ${x}->size() : 0U);`
        );
        lines.push(`if (${lenVar} > ${cd.maximum}U) {`);
        this.pushIssue(
          lines,
          {
            code: '"too_big"',
            origin: `detail::lengthOrigin(${x})`,
            maximum: cppNum(cd.maximum!),
            inclusive: "true",
            input: x,
            continueFlag: cont
          },
          errFn
        );
        lines.push("}");
        return lines;
      }
      case "length_equals": {
        const lenVar = this.next("len");
        lines.push(
          `const std::size_t ${lenVar} = (${x}.has_value() && ${x}->is_string()) ? detail::utf16Length(${x}->get_ref<const std::string&>()) : ((${x}.has_value() && ${x}->is_array()) ? ${x}->size() : 0U);`
        );
        lines.push(`if (${lenVar} > ${cd.length}U) {`);
        this.pushIssue(
          lines,
          {
            code: '"too_big"',
            origin: `detail::lengthOrigin(${x})`,
            maximum: cppNum(cd.length!),
            inclusive: "true",
            exact: "true",
            input: x,
            continueFlag: cont
          },
          errFn
        );
        lines.push(`} else if (${lenVar} < ${cd.length}U) {`);
        this.pushIssue(
          lines,
          {
            code: '"too_small"',
            origin: `detail::lengthOrigin(${x})`,
            minimum: cppNum(cd.length!),
            inclusive: "true",
            exact: "true",
            input: x,
            continueFlag: cont
          },
          errFn
        );
        lines.push("}");
        return lines;
      }
      case "string_format": {
        if (cd.format !== "regex" || !(cd.pattern instanceof RegExp)) {
          throw new Error(`Unsupported string_format "${cd.format}" at ${path}`);
        }
        const patStr = String(cd.pattern);
        lines.push(
          `if (!${x}.has_value() || !${x}->is_string() || !detail::matchRegex(${cppStringLiteral(patStr)}, ${x}->get_ref<const std::string&>())) {`
        );
        this.pushIssue(
          lines,
          {
            code: '"invalid_format"',
            origin: '"string"',
            format: '"regex"',
            pattern: cppStringLiteral(patStr),
            input: x,
            continueFlag: cont
          },
          errFn
        );
        lines.push("}");
        return lines;
      }
      case "overwrite": {
        const helper = OVERWRITES[String(cd.tx)];
        if (!helper) throw new Error(`Unsupported overwrite ${String(cd.tx)} at ${path}`);
        lines.push(`if (${x}.has_value() && ${x}->is_string()) { ${x} = nlohmann::json(${helper}(${x}->get_ref<const std::string&>())); }`);
        return lines;
      }
      case "custom": {
        if (cd.params !== undefined) throw new Error(`Unsupported refine with params at ${path}`);
        if (check._zod.traits?.has("$ZodType")) {
          if (!cd.fn || cd.fn.length > 1) throw new Error(`Unsupported refine payload reader at ${path}`);
          const ref = ruleOf(cd.fn);
          if (!ref) throw new Error(`Refinement not made by rule() at ${path}`);
          const where = FACTORIES.get(ref.factory);
          if (!where) throw new Error(`Refinement outside schema-rules at ${path}`);
          const argStrs = cppRuleCallArgs(ref.args, path);
          lines.push(`if (!rules::${where.name}(${[...argStrs, x].join(", ")})) {`);
          this.pushIssue(
            lines,
            {
              code: '"custom"',
              path: cppPathList(cd.path ?? []),
              input: x,
              continueFlag: cont
            },
            errFn
          );
          lines.push("}");
          return lines;
        }
        const ref = ruleOf(check);
        if (!ref) throw new Error(`superRefine not made by rule() at ${path}`);
        const where = FACTORIES.get(ref.factory);
        if (!where) throw new Error(`superRefine outside schema-rules at ${path}`);
        const argStrs = cppRuleCallArgs(ref.args, path);
        lines.push(`rules::${where.name}(${[...argStrs, x, `RefinementContext{iss, ${x}}`].join(", ")});`);
        return lines;
      }
      default:
        throw new Error(`Unsupported check "${cd.check}" at ${path}`);
    }
  }

  private emitBody(schema: Schema, v: string, path: string): string[] {
    const d: Def = schema._zod.def;
    if (d.coerce) throw new Error(`Unsupported coerced ${d.type} at ${path}`);
    const errFn = this.errorLambda(d.error, path);
    const lines: string[] = [];

    switch (d.type) {
      case "string":
        lines.push(`if (!${v}.has_value() || !${v}->is_string()) {`);
        this.pushIssue(lines, { code: '"invalid_type"', expected: '"string"', input: v }, errFn);
        lines.push("}");
        return lines;
      case "number":
        lines.push(`if (!detail::finiteNumber(${v}).has_value()) {`);
        this.pushIssue(lines, { code: '"invalid_type"', expected: '"number"', input: v }, errFn);
        lines.push("}");
        return lines;
      case "boolean":
        lines.push(`if (!${v}.has_value() || !${v}->is_boolean()) {`);
        this.pushIssue(lines, { code: '"invalid_type"', expected: '"boolean"', input: v }, errFn);
        lines.push("}");
        return lines;
      case "null":
        lines.push(`if (!${v}.has_value() || !${v}->is_null()) {`);
        this.pushIssue(lines, { code: '"invalid_type"', expected: '"null"', input: v }, errFn);
        lines.push("}");
        return lines;
      case "never":
        this.pushIssue(lines, { code: '"invalid_type"', expected: '"never"', input: v }, errFn);
        return lines;
      case "unknown":
      case "any":
        return lines;
      case "enum":
      case "literal": {
        const values: unknown[] = d.type === "enum" ? [...(schema._zod.values ?? [])] : (d.values ?? []);
        const valArrName = this.constant("nlohmann::json", cppJsonLiteral(values, path), "kVals");
        const matched = this.next("ok");
        lines.push(`bool ${matched} = false;`);
        lines.push(`if (${v}.has_value()) {`);
        if (values.every((val) => typeof val === "string")) {
          if (values.length <= 6) {
            lines.push(`  if (${v}->is_string()) {`);
            lines.push(`    const auto& s = ${v}->get_ref<const std::string&>();`);
            lines.push(
              `    ${matched} = (${values.map((val) => `s == ${cppStringLiteral(val as string)}`).join(" || ")});`
            );
            lines.push("  }");
          } else {
            const setName = this.constant(
              "std::unordered_set<std::string>",
              `std::unordered_set<std::string>{${values.map((val) => cppStringLiteral(val as string)).join(", ")}}`,
              "kSet"
            );
            lines.push(`  ${matched} = ${v}->is_string() && ${setName}().contains(${v}->get_ref<const std::string&>());`);
          }
        } else {
          lines.push(`  for (const auto& allowed : ${valArrName}()) { if (*${v} == allowed) { ${matched} = true; break; } }`);
        }
        lines.push("}");
        lines.push(`if (!${matched}) {`);
        this.pushIssue(lines, { code: '"invalid_value"', values: `${valArrName}()`, input: v }, errFn);
        lines.push("}");
        return lines;
      }
      case "optional": {
        if (schema._zod.traits?.has("$ZodExactOptional")) {
          throw new Error(`Unsupported exactOptional at ${path}`);
        }
        const inner = d.innerType;
        if (!inner) throw new Error(`optional without innerType at ${path}`);
        const innerFn = this.fn(inner, path);
        if (inner._zod.optin === "optional") {
          const hadVal = this.next("had");
          const f = this.next("f");
          const fb = this.fallback(inner, path) ? " || true" : "";
          lines.push(`const bool ${hadVal} = ${v}.has_value();`);
          lines.push(`const std::size_t ${f} = iss.size();`);
          lines.push(`${v} = ${innerFn}(std::move(${v}), iss);`);
          lines.push(`if (!${hadVal} && (iss.size() > ${f}${fb})) { iss.resize(${f}); ${v} = std::nullopt; }`);
        } else {
          lines.push(`if (${v}.has_value()) { ${v} = ${innerFn}(std::move(${v}), iss); }`);
        }
        return lines;
      }
      case "nullable": {
        if (!d.innerType) throw new Error(`nullable without innerType at ${path}`);
        const innerFn = this.fn(d.innerType, path);
        lines.push(`if (!${v}.has_value() || !${v}->is_null()) { ${v} = ${innerFn}(std::move(${v}), iss); }`);
        return lines;
      }
      case "default": {
        if (!d.innerType) throw new Error(`default without innerType at ${path}`);
        const first = d.defaultValue;
        const second = d.defaultValue;
        if (JSON.stringify(first) !== JSON.stringify(second)) {
          throw new Error(`Unsupported non-constant default at ${path}`);
        }
        const defConst = this.constant("nlohmann::json", cppJsonLiteral(first, path), "kDef");
        const innerFn = this.fn(d.innerType, path);
        lines.push(`if (!${v}.has_value()) { ${v} = ${defConst}(); } else { ${v} = ${innerFn}(std::move(${v}), iss); if (!${v}.has_value()) ${v} = ${defConst}(); }`);
        return lines;
      }
      case "lazy": {
        if (!schema._zod.innerType) throw new Error(`lazy without innerType at ${path}`);
        const innerFn = this.fn(schema._zod.innerType, path);
        lines.push(`${v} = ${innerFn}(std::move(${v}), iss);`);
        return lines;
      }
      case "array": {
        if (!d.element) throw new Error(`array without element at ${path}`);
        const elemFn = this.fn(d.element, `${path}[]`);
        const outVar = this.next("arr");
        const iVar = this.next("i");
        const fVar = this.next("f");
        const xVar = this.next("x");
        lines.push(`if (!${v}.has_value() || !${v}->is_array()) {`);
        this.pushIssue(lines, { code: '"invalid_type"', expected: '"array"', input: v }, errFn);
        lines.push("} else {");
        lines.push(`  nlohmann::json ${outVar} = nlohmann::json::array();`);
        lines.push(`  for (std::size_t ${iVar} = 0; ${iVar} < ${v}->size(); ++${iVar}) {`);
        lines.push(`    const std::size_t ${fVar} = iss.size();`);
        lines.push(`    JsValue ${xVar} = ${elemFn}(JsValue((*${v})[${iVar}]), iss);`);
        lines.push(`    if (iss.size() > ${fVar}) detail::prefix(iss, ${fVar}, static_cast<std::int64_t>(${iVar}));`);
        lines.push(`    ${outVar}.push_back(${xVar}.has_value() ? std::move(*${xVar}) : nlohmann::json(nullptr));`);
        lines.push("  }");
        lines.push(`  ${v} = std::move(${outVar});`);
        lines.push("}");
        return lines;
      }
      case "object":
        return this.emitObjectBody(schema, v, path, errFn);
      case "record":
        return this.emitRecordBody(schema, v, path, errFn);
      case "tuple":
        return this.emitTupleBody(schema, v, path, errFn);
      case "union":
        return this.emitUnionBody(schema, v, path, errFn);
      case "intersection": {
        if (!d.left || !d.right) throw new Error(`intersection without left/right at ${path}`);
        const leftFn = this.fn(d.left, `${path}&L`);
        const rightFn = this.fn(d.right, `${path}&R`);
        const li = this.next("li");
        const ri = this.next("ri");
        const lv = this.next("lv");
        const rv = this.next("rv");
        lines.push(`{ std::vector<RawIssue> ${li}, ${ri};`);
        lines.push(`  JsValue ${lv} = ${leftFn}(${v}, ${li});`);
        lines.push(`  JsValue ${rv} = ${rightFn}(${v}, ${ri});`);
        lines.push(`  ${v} = detail::intersect(iss, ${lv}, ${li}, ${rv}, ${ri}, ${v}); }`);
        return lines;
      }
      case "pipe": {
        if (schema._zod.traits?.has("$ZodCodec")) throw new Error(`Unsupported codec at ${path}`);
        if (!d.in || !d.out) throw new Error(`pipe without in/out at ${path}`);
        const inFn = this.fn(d.in, `${path}.in`);
        const outFn = this.fn(d.out, `${path}.out`);
        const f = this.next("f");
        lines.push(`const std::size_t ${f} = iss.size();`);
        lines.push(`${v} = ${inFn}(std::move(${v}), iss);`);
        lines.push(`if (iss.size() == ${f}) { ${v} = ${outFn}(std::move(${v}), iss); }`);
        return lines;
      }
      case "transform": {
        if (!d.transform || d.transform.length > 1) throw new Error(`Unsupported transform at ${path}`);
        const ref = ruleOf(d.transform);
        if (!ref) throw new Error(`Transform not made by rule() at ${path}`);
        const where = FACTORIES.get(ref.factory);
        if (!where) throw new Error(`Transform outside schema-rules at ${path}`);
        const argStrs = cppRuleCallArgs(ref.args, path);
        lines.push(`${v} = rules::${where.name}(${[...argStrs, v].join(", ")});`);
        return lines;
      }
      default:
        throw new Error(`Unsupported Zod type "${String(d.type)}" at ${path}`);
    }
  }

  private emitObjectBody(schema: Schema, v: string, path: string, errFn: string | null): string[] {
    const d: Def = schema._zod.def;
    const shape: Record<string, Schema> = d.shape ?? {};
    const outVar = this.next("obj");
    const lines: string[] = [];

    lines.push(`if (!${v}.has_value() || !${v}->is_object()) {`);
    this.pushIssue(lines, { code: '"invalid_type"', expected: '"object"', input: v }, errFn);
    lines.push("} else {");
    lines.push(`  nlohmann::json ${outVar} = nlohmann::json::object();`);

    for (const [key, field] of Object.entries(shape)) {
      const kLit = cppStringLiteral(key);
      const optin = field._zod.optin === "optional";
      const optout = field._zod.optout === "optional";
      const fieldFn = this.fn(field, `${path}.${key}`);
      const itVar = this.next("it");
      const presVar = this.next("pres");
      const fVar = this.next("f");
      const xVar = this.next("x");
      lines.push(`  { const auto ${itVar} = ${v}->find(${kLit});`);
      lines.push(`    const bool ${presVar} = (${itVar} != ${v}->end());`);
      lines.push(`    const std::size_t ${fVar} = iss.size();`);
      lines.push(`    JsValue ${xVar} = ${fieldFn}(${presVar} ? JsValue(*${itVar}) : JsValue(std::nullopt), iss);`);
      if (optin && optout) {
        lines.push(`    if (iss.size() > ${fVar}) { if (${presVar}) detail::prefix(iss, ${fVar}, std::string(${kLit})); else iss.resize(${fVar}); }`);
        lines.push(`    if (${xVar}.has_value()) ${outVar}[${kLit}] = std::move(*${xVar});`);
      } else if (!optin) {
        lines.push(`    if (iss.size() > ${fVar}) { detail::prefix(iss, ${fVar}, std::string(${kLit})); }`);
        lines.push(`    else if (!${presVar}) {`);
        this.pushIssue(
          lines,
          { code: '"invalid_type"', expected: '"nonoptional"', path: `{std::string(${kLit})}`, input: "std::nullopt" },
          null
        );
        lines.push("    }");
        lines.push(`    if (${presVar} && ${xVar}.has_value()) ${outVar}[${kLit}] = std::move(*${xVar});`);
      } else {
        lines.push(`    if (iss.size() > ${fVar}) detail::prefix(iss, ${fVar}, std::string(${kLit}));`);
        lines.push(`    if (${xVar}.has_value()) ${outVar}[${kLit}] = std::move(*${xVar});`);
      }
      lines.push("  }");
    }

    if (d.catchall) {
      const shapeKeys = Object.keys(shape);
      const keySetName = this.constant(
        "std::unordered_set<std::string>",
        `std::unordered_set<std::string>{${shapeKeys.map((k) => cppStringLiteral(k)).join(", ")}}`,
        "kKeys"
      );
      const t = d.catchall._zod.def.type;
      const catchallHasChecks = Boolean(
        d.catchall._zod.def.checks?.length || d.catchall._zod.traits?.has("$ZodCheck")
      );
      if (t === "never" && !catchallHasChecks) {
        const unVar = this.next("un");
        lines.push(`  std::vector<std::string> ${unVar};`);
        lines.push(`  for (const auto& [k, _val] : ${v}->items()) {`);
        lines.push(`    if (k == "__proto__" || ${keySetName}().contains(k)) continue;`);
        lines.push(`    ${unVar}.push_back(k);`);
        lines.push("  }");
        lines.push(`  if (!${unVar}.empty()) {`);
        this.pushIssue(lines, { code: '"unrecognized_keys"', keys: `std::move(${unVar})`, input: v }, errFn);
        lines.push("  }");
      } else if ((t === "unknown" || t === "any") && !catchallHasChecks) {
        lines.push(`  for (const auto& [k, val] : ${v}->items()) {`);
        lines.push(`    if (k == "__proto__" || ${keySetName}().contains(k)) continue;`);
        lines.push(`    ${outVar}[k] = val;`);
        lines.push("  }");
      } else {
        const catchFn = this.fn(d.catchall, `${path}.*`);
        const fVar = this.next("f");
        const cxVar = this.next("cx");
        lines.push(`  for (const auto& [k, val] : ${v}->items()) {`);
        lines.push(`    if (k == "__proto__" || ${keySetName}().contains(k)) continue;`);
        lines.push(`    const std::size_t ${fVar} = iss.size();`);
        lines.push(`    JsValue ${cxVar} = ${catchFn}(JsValue(val), iss);`);
        lines.push(`    if (iss.size() > ${fVar}) detail::prefix(iss, ${fVar}, k);`);
        lines.push(`    if (${cxVar}.has_value()) ${outVar}[k] = std::move(*${cxVar});`);
        lines.push("  }");
      }
    }

    lines.push(`  ${v} = std::move(${outVar});`);
    lines.push("}");
    return lines;
  }

  private emitRecordBody(schema: Schema, v: string, path: string, errFn: string | null): string[] {
    const d: Def = schema._zod.def;
    if (!d.keyType || !d.valueType) throw new Error(`record without keyType/valueType at ${path}`);
    const keyFn = this.fn(d.keyType, `${path}.key`);
    const valFn = this.fn(d.valueType, `${path}.value`);
    const outVar = this.next("rec");
    const kiVar = this.next("ki");
    const krVar = this.next("kr");
    const fVar = this.next("f");
    const xVar = this.next("x");

    const lines: string[] = [];
    lines.push(`if (!${v}.has_value() || !${v}->is_object()) {`);
    this.pushIssue(lines, { code: '"invalid_type"', expected: '"record"', input: v }, errFn);
    lines.push("} else {");
    lines.push(`  nlohmann::json ${outVar} = nlohmann::json::object();`);
    lines.push(`  for (const auto& [k, val] : ${v}->items()) {`);
    lines.push(`    if (k == "__proto__") continue;`);
    lines.push(`    std::vector<RawIssue> ${kiVar};`);
    lines.push(`    JsValue ${krVar} = ${keyFn}(JsValue(nlohmann::json(k)), ${kiVar});`);
    lines.push(`    if (!${kiVar}.empty() && detail::isNumericRecordKey(k)) {`);
    lines.push(`      std::vector<RawIssue> numIss;`);
    lines.push(`      JsValue numRes = ${keyFn}(JsValue(nlohmann::json(std::stod(k))), numIss);`);
    lines.push(`      if (numIss.empty()) { ${kiVar}.clear(); ${krVar} = std::move(numRes); }`);
    lines.push("    }");
    lines.push(`    if (!${kiVar}.empty()) {`);
    lines.push(`      std::vector<ValidationIssue> fin; fin.reserve(${kiVar}.size());`);
    lines.push(`      for (const auto& item : ${kiVar}) fin.push_back(detail::finalizeIssue(item));`);
    this.pushIssue(
      lines,
      {
        code: '"invalid_key"',
        origin: '"record"',
        keyIssues: "std::move(fin)",
        path: "{k}",
        input: "JsValue(nlohmann::json(k))"
      },
      errFn
    );
    lines.push("      continue;");
    lines.push("    }");
    lines.push(`    const std::size_t ${fVar} = iss.size();`);
    lines.push(`    JsValue ${xVar} = ${valFn}(JsValue(val), iss);`);
    lines.push(`    if (iss.size() > ${fVar}) detail::prefix(iss, ${fVar}, k);`);
    lines.push(`    const std::string outKey = (${krVar}.has_value() && ${krVar}->is_string()) ? ${krVar}->get<std::string>() : k;`);
    lines.push(`    if (${xVar}.has_value()) ${outVar}[outKey] = std::move(*${xVar});`);
    lines.push("  }");
    lines.push(`  ${v} = std::move(${outVar});`);
    lines.push("}");
    return lines;
  }

  private emitTupleBody(schema: Schema, v: string, path: string, errFn: string | null): string[] {
    const d: Def = schema._zod.def;
    const items: Schema[] = d.items ?? [];
    const optStart = (key: "optin" | "optout"): number => {
      for (let i = items.length - 1; i >= 0; --i) {
        if (items[i] && items[i]!._zod[key] !== "optional") return i + 1;
      }
      return 0;
    };
    const optinStart = optStart("optin");
    const optoutStart = optStart("optout");
    const outVar = this.next("tup");
    const okVar = this.next("ok");
    const lines: string[] = [];

    lines.push(`if (!${v}.has_value() || !${v}->is_array()) {`);
    this.pushIssue(lines, { code: '"invalid_type"', expected: '"tuple"', input: v }, errFn);
    lines.push("} else {");
    lines.push(`  nlohmann::json ${outVar} = nlohmann::json::array();`);
    lines.push(`  bool ${okVar} = true;`);
    if (!d.rest) {
      lines.push(`  if (${v}->size() < ${optinStart}U) {`);
      this.pushIssue(
        lines,
        { code: '"too_small"', origin: '"array"', minimum: cppNum(optinStart), inclusive: "true", input: v },
        errFn
      );
      lines.push(`    ${okVar} = false;`);
      lines.push(`  } else if (${v}->size() > ${items.length}U) {`);
      this.pushIssue(
        lines,
        { code: '"too_big"', origin: '"array"', maximum: cppNum(items.length), inclusive: "true", input: v },
        errFn
      );
      lines.push("  }");
    }
    lines.push(`  if (${okVar}) {`);
    const itemFns = items.map((item, i) => this.fn(item, `${path}[${i}]`));
    lines.push(`    std::vector<std::pair<JsValue, std::vector<RawIssue>>> rs;`);
    lines.push(`    rs.reserve(${items.length}U);`);
    itemFns.forEach((itemFn, i) => {
      lines.push(`    { std::vector<RawIssue> ri;`);
      lines.push(`      JsValue elem = (${i}U < ${v}->size()) ? JsValue((*${v})[${i}U]) : JsValue(std::nullopt);`);
      lines.push(`      JsValue rv = ${itemFn}(std::move(elem), ri);`);
      lines.push(`      rs.emplace_back(std::move(rv), std::move(ri)); }`);
    });
    const outOptArr = `{${items.map((item) => (item._zod.optout === "optional" ? "true" : "false")).join(", ")}}`;
    lines.push(`    std::vector<JsValue> vals(${items.length}U);`);
    lines.push(`    for (std::size_t i = 0; i < ${items.length}U; ++i) {`);
    lines.push(`      auto& [rv, ri] = rs[i];`);
    lines.push(`      if (!ri.empty()) {`);
    lines.push(`        if (!(i < ${v}->size()) && i >= ${optoutStart}U) { vals.resize(i); break; }`);
    lines.push(`        detail::prefix(ri, 0, static_cast<std::int64_t>(i));`);
    lines.push(`        for (auto& e : ri) iss.push_back(std::move(e));`);
    lines.push("      }");
    lines.push("      vals[i] = std::move(rv);");
    lines.push("    }");
    if (items.length > 0) {
      lines.push(`    constexpr bool outOpt[${items.length}] = ${outOptArr};`);
      lines.push(`    while (vals.size() > ${v}->size() && !vals.empty()) {`);
      lines.push(`      const std::size_t last = vals.size() - 1U;`);
      lines.push(`      if (outOpt[last] && !vals[last].has_value()) vals.pop_back(); else break;`);
      lines.push("    }");
    }
    lines.push(`    for (auto& item : vals) ${outVar}.push_back(item.has_value() ? std::move(*item) : nlohmann::json(nullptr));`);
    if (d.rest) {
      const restFn = this.fn(d.rest, `${path}[...]`);
      lines.push(`    for (std::size_t i = ${items.length}U; i < ${v}->size(); ++i) {`);
      lines.push(`      std::vector<RawIssue> ri;`);
      lines.push(`      JsValue rv = ${restFn}(JsValue((*${v})[i]), ri);`);
      lines.push(`      if (!ri.empty()) { detail::prefix(ri, 0, static_cast<std::int64_t>(i)); for (auto& e : ri) iss.push_back(std::move(e)); }`);
      lines.push(`      ${outVar}.push_back(rv.has_value() ? std::move(*rv) : nlohmann::json(nullptr));`);
      lines.push("    }");
    }
    lines.push("  }");
    lines.push(`  ${v} = std::move(${outVar});`);
    lines.push("}");
    return lines;
  }

  private emitUnionBody(schema: Schema, v: string, path: string, errFn: string | null): string[] {
    const d: Def = schema._zod.def;
    const options: Schema[] = d.options ?? [];
    const lines: string[] = [];

    if (d.discriminator !== undefined) {
      const discLit = cppStringLiteral(d.discriminator);
      const map = new Map<unknown, Schema>();
      options.forEach((option, index) => {
        const values = option._zod.propValues?.[d.discriminator ?? ""];
        if (!values || values.size === 0) {
          throw new Error(`Discriminated union option missing discriminator at ${path}|${index}`);
        }
        for (const val of values) map.set(val, option);
      });
      const optsConst = this.constant("nlohmann::json", cppJsonLiteral([...map.keys()], path), "kDisc");
      const itVar = this.next("dit");
      const matched = this.next("dm");
      lines.push(`if (!${v}.has_value() || !${v}->is_object()) {`);
      this.pushIssue(lines, { code: '"invalid_type"', expected: '"object"', input: v }, errFn);
      lines.push("} else {");
      lines.push(`  const auto ${itVar} = ${v}->find(${discLit});`);
      lines.push(`  bool ${matched} = false;`);
      lines.push(`  if (${itVar} != ${v}->end()) {`);
      let first = true;
      options.forEach((option, index) => {
        const vals = [...map].filter(([, o]) => o === option).map(([val]) => val);
        if (vals.length === 0) return;
        const optFn = this.fn(option, `${path}|${index}`);
        const cond = vals
          .map((val) =>
            typeof val === "string"
              ? `(${itVar}->is_string() && ${itVar}->get_ref<const std::string&>() == ${cppStringLiteral(val)})`
              : `(*${itVar} == ${cppJsonLiteral(val, path)})`
          )
          .join(" || ");
        lines.push(`    ${first ? "if" : "else if"} (${cond}) { ${v} = ${optFn}(std::move(${v}), iss); ${matched} = true; }`);
        first = false;
      });
      lines.push("  }");
      lines.push(`  if (!${matched}) {`);
      this.pushIssue(
        lines,
        {
          code: '"invalid_union"',
          note: '"No matching discriminator"',
          discriminator: discLit,
          options: `${optsConst}()`,
          unionErrors: "std::vector<std::vector<ValidationIssue>>{}",
          path: `{std::string(${discLit})}`,
          input: v
        },
        errFn
      );
      lines.push("  }");
      lines.push("}");
      return lines;
    }

    if (options.length === 1) {
      const onlyFn = this.fn(options[0]!, `${path}|0`);
      lines.push(`${v} = ${onlyFn}(std::move(${v}), iss);`);
      return lines;
    }

    const okVar = this.next("uok");
    const rsVar = this.next("urs");
    lines.push(`{ std::vector<std::pair<JsValue, std::vector<RawIssue>>> ${rsVar};`);
    lines.push(`  ${rsVar}.reserve(${options.length}U);`);
    lines.push(`  bool ${okVar} = false;`);
    options.forEach((option, index) => {
      const optFn = this.fn(option, `${path}|${index}`);
      lines.push(`  ${index === 0 ? "" : `if (!${okVar}) `}{`);
      lines.push(`    std::vector<RawIssue> oi;`);
      lines.push(`    JsValue r = ${optFn}(${v}, oi);`);
      lines.push(`    if (oi.empty()) { ${v} = std::move(r); ${okVar} = true; } else { ${rsVar}.emplace_back(std::move(r), std::move(oi)); }`);
      lines.push("  }");
    });
    lines.push(`  if (!${okVar}) {`);
    lines.push(`    std::vector<std::size_t> na;`);
    lines.push(`    for (std::size_t i = 0; i < ${rsVar}.size(); ++i) { if (!detail::aborted(${rsVar}[i].second, 0)) na.push_back(i); }`);
    lines.push(`    if (na.size() == 1U) {`);
    lines.push(`      ${v} = std::move(${rsVar}[na[0]].first);`);
    lines.push(`      for (auto& e : ${rsVar}[na[0]].second) iss.push_back(std::move(e));`);
    lines.push("    } else {");
    lines.push(`      std::vector<std::vector<ValidationIssue>> errs; errs.reserve(${rsVar}.size());`);
    lines.push(`      for (const auto& branch : ${rsVar}) {`);
    lines.push(`        std::vector<ValidationIssue> b; b.reserve(branch.second.size());`);
    lines.push(`        for (const auto& e : branch.second) b.push_back(detail::finalizeIssue(e));`);
    lines.push("        errs.push_back(std::move(b));");
    lines.push("      }");
    this.pushIssue(lines, { code: '"invalid_union"', unionErrors: "std::move(errs)", input: v }, errFn);
    lines.push("    }");
    lines.push("  }");
    lines.push("}");
    return lines;
  }

  fn(schema: Schema, path: string): string {
    const existing = this.names.get(schema);
    if (existing) return existing;
    const name = `p${this.names.size}`;
    this.names.set(schema, name);
    this.decls.push(`static JsValue ${name}(JsValue v, std::vector<RawIssue>& iss);`);
    const defIndex = this.defs.length;
    this.defs.push("");

    const bodyLines = this.emitBody(schema, "v", path);
    const checkLines = this.emitChecks(schema, "v", "from", path);
    const usesIss =
      bodyLines.some((l) => /\biss\b/.test(l)) || checkLines.some((l) => /\biss\b/.test(l));
    const fnLines: string[] = [
      `static JsValue ${name}(JsValue v, [[maybe_unused]] std::vector<RawIssue>& iss) {`
    ];
    if (checkLines.length > 0) {
      fnLines.push("  const std::size_t from = iss.size();");
    }
    if (!usesIss) {
      fnLines.push("  (void)iss;");
    }
    fnLines.push(...bodyLines.map((l) => `  ${l}`));
    fnLines.push(...checkLines.map((l) => `  ${l}`));
    fnLines.push("  return v;");
    fnLines.push("}");
    this.defs[defIndex] = fnLines.join("\n");
    return name;
  }

  render(opts: ValidatorEmitOptions, exports: Array<{ name: string; fn: string }>): GeneratedValidatorCppFiles {
    const banner = [
      `// Generated by ${opts.sourceLabel}.`,
      `// Do not edit. Run \`${opts.regenerateCommand}\`.`,
      ""
    ];

    const headerLines = [
      ...banner,
      "#pragma once",
      "",
      "#include <nodetool/protocol/validation.h>",
      "",
      `namespace ${opts.namespaceName} {`,
      ""
    ];
    for (const exp of exports) {
      headerLines.push(
        `ValidationResult validate_${exp.name}(const nlohmann::json& input);`,
        `ValidationResult validate_${exp.name}(const JsValue& input);`
      );
    }
    headerLines.push("", `} // namespace ${opts.namespaceName}`, "");

    const sourceLines = [
      ...banner,
      `#include <nodetool/protocol/generated/${opts.headerFileName}>`,
      "#include <nodetool/protocol/rules.h>",
      "",
      "#include <cstddef>",
      "#include <cstdint>",
      "#include <string>",
      "#include <unordered_set>",
      "#include <utility>",
      "#include <vector>",
      "",
      `namespace ${opts.namespaceName} {`,
      "namespace {",
      "",
      ...this.constDecls,
      "",
      ...this.decls,
      "",
      ...this.defs,
      "",
      "} // namespace",
      ""
    ];

    for (const exp of exports) {
      sourceLines.push(
        `ValidationResult validate_${exp.name}(const JsValue& input) {`,
        `  return detail::runSchemaCheck(input, ${exp.fn});`,
        "}",
        `ValidationResult validate_${exp.name}(const nlohmann::json& input) {`,
        `  return validate_${exp.name}(JsValue(input));`,
        "}",
        ""
      );
    }
    sourceLines.push(`} // namespace ${opts.namespaceName}`, "");

    return {
      header: headerLines.join("\n"),
      source: sourceLines.join("\n")
    };
  }
}

export function emitCppValidators(
  mod: Record<string, unknown>,
  names: readonly string[],
  opts: ValidatorEmitOptions
): GeneratedValidatorCppFiles {
  const emitter = new CppValidatorEmitter();
  const exports = names.map((name) => {
    const schema = mod[name] as Schema | undefined;
    if (!schema?._zod) {
      throw new Error(`${opts.sourceLabel}: ${name} is not a Zod schema`);
    }
    return { name, fn: emitter.fn(schema, `${opts.namespaceName}.${name}`) };
  });
  return emitter.render(opts, exports);
}
