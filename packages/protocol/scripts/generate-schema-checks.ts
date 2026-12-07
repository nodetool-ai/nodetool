/**
 * Generates the compiled schema checks in `src/schema-checks/<module>.ts`:
 * one plain function per Zod schema, with Zod 4's output (defaults, stripped
 * unknown keys, transforms) and, on failure, Zod's issues. The server and the
 * QuickJS guests run these checks. Zod stays the definition language only.
 *
 *   tsx scripts/generate-schema-checks.ts           write the modules
 *   tsx scripts/generate-schema-checks.ts --check   fail when a module drifts
 *
 * A construct the generator does not know fails the run with the schema path
 * and the construct name. Refinements, transforms and message functions must
 * come from `src/schema-rules/` through `rule()`, so the generated module can
 * import the same function. See docs/schema-checks.md.
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as assets from "../src/api-schemas/assets.js";
import * as jobs from "../src/api-schemas/jobs.js";
import * as messages from "../src/api-schemas/messages.js";
import * as projects from "../src/api-schemas/projects.js";
import * as scripts from "../src/api-schemas/scripts.js";
import * as sketch from "../src/api-schemas/sketch.js";
import * as storyboards from "../src/api-schemas/storyboards.js";
import * as threads from "../src/api-schemas/threads.js";
import * as timeline from "../src/api-schemas/timeline.js";
import * as workflows from "../src/api-schemas/workflows.js";
import * as commonRules from "../src/schema-rules/common.js";
import * as productionRules from "../src/schema-rules/production.js";
import * as storyboardRules from "../src/schema-rules/storyboards.js";
import * as timelineRules from "../src/schema-rules/timeline.js";
import { ruleOf } from "../src/schema-rules/registry.js";

const here = dirname(fileURLToPath(import.meta.url));
const OUT_DIR = resolve(here, "../src/schema-checks");

/** The schemas to compile, by `src/api-schemas/` module. */
export const COMPILED_SCHEMAS = {
  timeline: {
    module: timeline,
    names: [
      "timelineDocument",
      "timelineSequenceResponse",
      "timelineSequenceListItem",
      "timelineListOutput",
      "patchTimelineInput",
      "timelineUpdateInput",
      "timelineUpdateOutput"
    ]
  },
  workflows: {
    module: workflows,
    names: ["graph", "workflowResponse", "updateInput", "updateOutput", "autosaveInput", "autosaveOutput", "listOutput"]
  },
  scripts: {
    module: scripts,
    names: [
      "scriptDocument",
      "scriptResponse",
      "scriptListItem",
      "scriptListOutput",
      "patchScriptInput",
      "scriptUpdateInput",
      "scriptUpdateOutput"
    ]
  },
  storyboards: {
    module: storyboards,
    names: [
      "storyboardDocument",
      "storyboardResponse",
      "storyboardListItem",
      "storyboardListOutput",
      "patchStoryboardInput",
      "storyboardUpdateInput",
      "storyboardUpdateOutput"
    ]
  },
  sketch: {
    module: sketch,
    names: [
      "imageDocumentData",
      "imageDocumentResponse",
      "imageDocumentListItem",
      "imageDocumentListOutput",
      "patchImageDocumentInput",
      "imageDocumentUpdateInput",
      "imageDocumentUpdateOutput"
    ]
  },
  assets: { module: assets, names: ["assetResponse", "listOutput"] },
  jobs: { module: jobs, names: ["jobResponse", "listOutput"] },
  threads: { module: threads, names: ["threadResponse", "listOutput"] },
  messages: { module: messages, names: ["messageResponse", "listOutput"] },
  projects: { module: projects, names: ["projectResponse", "projectListOutput"] }
} as const;

const RULE_MODULES: Record<string, Record<string, unknown>> = {
  common: commonRules,
  production: productionRules,
  storyboards: storyboardRules,
  timeline: timelineRules
};

/** Where each rule factory is exported, so a generated module can import it. */
const FACTORIES = new Map<unknown, { file: string; name: string }>();
for (const [file, mod] of Object.entries(RULE_MODULES)) {
  for (const [name, value] of Object.entries(mod)) {
    if (typeof value === "function") FACTORIES.set(value, { file, name });
  }
}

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

export class UnsupportedSchemaError extends Error {
  constructor(path: string, construct: string) {
    super(`Unsupported construct "${construct}" at ${path}`);
    this.name = "UnsupportedSchemaError";
  }
}

function escapeCodeChars(text: string): string {
  return text.replace(/[<>\u2028\u2029]/g, (ch) =>
    `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`
  );
}

function safeJsonString(value: string): string {
  return escapeCodeChars(JSON.stringify(value));
}

/** Source text for a JSON-like constant. A fresh object each time it runs. */
function lit(value: unknown, path: string): string {
  if (value === undefined) return "undefined";
  if (value === null) return "null";
  switch (typeof value) {
    case "string":
      return safeJsonString(value);
    case "boolean":
      return JSON.stringify(value);
    case "number":
      if (Number.isNaN(value)) return "Number.NaN";
      if (value === Infinity) return "Infinity";
      if (value === -Infinity) return "-Infinity";
      if (Object.is(value, -0)) return "-0";
      return String(value);
    case "object": {
      if (Array.isArray(value)) return `[${value.map((v) => lit(v, path)).join(", ")}]`;
      if (Object.getPrototypeOf(value) !== Object.prototype) {
        throw new UnsupportedSchemaError(path, `constant of class ${(value as object).constructor?.name}`);
      }
      const entries = Object.entries(value as Record<string, unknown>).map(([k, v]) => `${safeJsonString(k)}: ${lit(v, path)}`);
      return `{ ${entries.join(", ")} }`;
    }
    default:
      throw new UnsupportedSchemaError(path, `constant of type ${typeof value}`);
  }
}

const LENGTH_WHEN = /^\(payload\) => \{\s*const val = payload\.value;\s*return !util\.nullish\(val\) && val\.length !== undefined;\s*\}$/;
const OVERWRITES: Record<string, string> = {
  "(input) => input.trim()": "trim()",
  "(input) => input.toLowerCase()": "toLowerCase()",
  "(input) => input.toUpperCase()": "toUpperCase()"
};
const NUMBER_FORMAT_RANGES: Record<string, [number, number]> = {
  safeint: [Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER],
  int32: [-2147483648, 2147483647],
  uint32: [0, 4294967295],
  float32: [-3.4028234663852886e38, 3.4028234663852886e38],
  float64: [-Number.MAX_VALUE, Number.MAX_VALUE]
};
/** Types whose check code is written into the parent function. */
const INLINE = new Set(["string", "number", "boolean", "null", "unknown", "any", "enum", "literal"]);
/** Types that hand their own payload to the inner schema. */
const PASS_THROUGH = new Set(["optional", "nullable", "default", "lazy"]);

/** Emits one generated module. */
class ModuleEmitter {
  private readonly functions: string[] = [];
  private readonly names = new Map<Schema, string>();
  private readonly consts: string[] = [];
  private readonly constNames = new Map<string, string>();
  readonly ruleImports = new Map<string, Set<string>>();
  readonly runtimeImports = new Set<string>(["schemaCheck", "type RawIssue", "type SchemaCheck"]);
  private tmp = 0;

  private next(prefix: string): string {
    return `${prefix}${this.tmp++}`;
  }

  private constant(source: string, prefix = "C"): string {
    let name = this.constNames.get(source);
    if (!name) {
      name = `${prefix}${this.constNames.size}`;
      this.constNames.set(source, name);
      this.consts.push(`const ${name} = ${source};`);
    }
    return name;
  }

  private rt(name: string): string {
    this.runtimeImports.add(name);
    return name;
  }

  /** The source of a call to the rule factory that made `made`. */
  private ruleInstance(made: unknown, path: string, what: string): string {
    const ref = typeof made === "object" || typeof made === "function" ? ruleOf(made as object) : undefined;
    if (!ref) throw new UnsupportedSchemaError(path, `${what} not made by rule()`);
    const where = FACTORIES.get(ref.factory);
    if (!where) throw new UnsupportedSchemaError(path, `${what} from a factory outside src/schema-rules/`);
    let names = this.ruleImports.get(where.file);
    if (!names) this.ruleImports.set(where.file, (names = new Set()));
    names.add(where.name);
    return this.constant(`${where.name}(${ref.args.map((a) => lit(a, path)).join(", ")})`, "R");
  }

  /** The error function of a schema or check, as a constant, or "undefined". */
  private errorFn(error: unknown, path: string): string {
    if (error === undefined) return "undefined";
    if (typeof error !== "function") throw new UnsupportedSchemaError(path, "error that is not a function");
    if (ruleOf(error)) return this.ruleInstance(error, path, "error function");
    if (error.length !== 0) throw new UnsupportedSchemaError(path, "error function that reads the issue");
    const result = (error as () => unknown)();
    if (typeof result === "string") return this.constant(`() => ${safeJsonString(result)}`, "E");
    if (result && typeof result === "object" && typeof (result as { message?: unknown }).message === "string") {
      return this.constant(`() => (${escapeCodeChars(lit(result, path))})`, "E");
    }
    throw new UnsupportedSchemaError(path, "error function without a constant message");
  }

  private typeIssue(expected: string, x: string, err: string, extra = ""): string {
    return `iss.push({ expected: ${JSON.stringify(expected)}, code: "invalid_type", input: ${x}, inst: ${err}${extra} });`;
  }

  /** True when the payload of `schema` can carry Zod's `aborted` flag from a pipe. */
  private reachesPipe(schema: Schema): boolean {
    const d: Def = schema._zod.def;
    if (d.type === "pipe") return true;
    if (d.type === "lazy" && schema._zod.innerType) return this.reachesPipe(schema._zod.innerType);
    if (d.type && PASS_THROUGH.has(d.type) && d.innerType) return this.reachesPipe(d.innerType);
    return false;
  }

  /** Whether a run of `schema` sets Zod's `fallback` flag: always, never, or unknown. */
  private fallback(schema: Schema, path: string): boolean {
    const d: Def = schema._zod.def;
    if (d.type === "transform") return true;
    if (d.type === "pipe" && d.in) return this.fallback(d.in, path);
    if (d.type === "lazy" && schema._zod.innerType) return this.fallback(schema._zod.innerType, path);
    if ((d.type === "optional" || d.type === "nullable" || d.type === "default") && d.innerType) {
      if (!this.fallback(d.innerType, path)) return false;
      throw new UnsupportedSchemaError(path, `optional around ${d.type} around a transform`);
    }
    return false;
  }

  /** Code that runs the checks of `schema` on `x`. `from` is the first issue of this payload. */
  private checks(schema: Schema, x: string, from: string, path: string): string {
    const list: Schema[] = [...(schema._zod.traits?.has("$ZodCheck") ? [schema] : []), ...(schema._zod.def.checks ?? [])];
    if (list.length === 0) return "";
    if (this.reachesPipe(schema)) throw new UnsupportedSchemaError(path, "checks on a pipe");
    const ab = this.next("ab");
    let bodyCode = "";
    list.forEach((check, index) => {
      const cd: Def = check._zod.def;
      const last = index === list.length - 1;
      const body = this.checkBody(check, x, `${path}.${cd.check}`);
      const c = this.next("c");
      const start = last ? "" : `const ${c} = iss.length;`;
      const track = last ? "" : `if (!${ab} && iss.length > ${c}) ${ab} = ${this.rt("aborted")}(iss, ${c});`;
      if (cd.when) {
        if (!LENGTH_WHEN.test(String(cd.when))) throw new UnsupportedSchemaError(path, `check "${cd.check}" with a when function`);
        bodyCode += `if (!${this.rt("explicitlyAborted")}(iss, ${from}) && ${x} != null && ${x}.length !== undefined) { ${start} ${body} ${track} }`;
      } else {
        bodyCode += `if (!${ab}) { ${start} ${body} ${track} }`;
      }
    });
    // Register `aborted` only when the generated checks actually read `ab`.
    return bodyCode.includes(ab) ? `let ${ab} = ${this.rt("aborted")}(iss, ${from});${bodyCode}` : bodyCode;
  }

  private checkBody(check: Schema, x: string, path: string): string {
    const cd: Def = check._zod.def;
    const cont = cd.abort ? "false" : "true";
    const err = this.errorFn(cd.error, path);
    switch (cd.check) {
      case "greater_than":
      case "less_than": {
        if (typeof cd.value !== "number") throw new UnsupportedSchemaError(path, `${cd.check} on ${typeof cd.value}`);
        const big = cd.check === "less_than";
        const op = big ? (cd.inclusive ? "<=" : "<") : cd.inclusive ? ">=" : ">";
        const bound = big ? "maximum" : "minimum";
        return `if (!(${x} ${op} ${lit(cd.value, path)})) iss.push({ origin: "number", code: ${big ? '"too_big"' : '"too_small"'}, ${bound}: ${lit(cd.value, path)}, input: ${x}, inclusive: ${cd.inclusive}, inst: ${err}, continue: ${cont} });`;
      }
      case "number_format": {
        const range = NUMBER_FORMAT_RANGES[cd.format ?? "float64"];
        if (!range) throw new UnsupportedSchemaError(path, `number format ${cd.format}`);
        const [min, max] = range;
        const isInt = String(cd.format).includes("int");
        let code = "";
        if (isInt) {
          code +=
            `if (!Number.isInteger(${x})) { iss.push({ expected: "int", format: ${JSON.stringify(cd.format)}, code: "invalid_type", continue: false, input: ${x}, inst: ${err} }); }` +
            ` else if (!Number.isSafeInteger(${x})) { if (${x} > 0) iss.push({ input: ${x}, code: "too_big", maximum: Number.MAX_SAFE_INTEGER, note: "Integers must be within the safe integer range.", inst: ${err}, origin: "int", inclusive: true, continue: ${cont} });` +
            ` else iss.push({ input: ${x}, code: "too_small", minimum: Number.MIN_SAFE_INTEGER, note: "Integers must be within the safe integer range.", inst: ${err}, origin: "int", inclusive: true, continue: ${cont} }); } else {`;
        }
        code +=
          `if (${x} < ${lit(min, path)}) iss.push({ origin: "number", input: ${x}, code: "too_small", minimum: ${lit(min, path)}, inclusive: true, inst: ${err}, continue: ${cont} });` +
          `if (${x} > ${lit(max, path)}) iss.push({ origin: "number", input: ${x}, code: "too_big", maximum: ${lit(max, path)}, inclusive: true, inst: ${err}, continue: ${cont} });`;
        return isInt ? `${code} }` : code;
      }
      case "min_length":
        return `if (${x}.length < ${cd.minimum}) iss.push({ origin: ${this.rt("lengthOrigin")}(${x}), code: "too_small", minimum: ${cd.minimum}, inclusive: true, input: ${x}, inst: ${err}, continue: ${cont} });`;
      case "max_length":
        return `if (${x}.length > ${cd.maximum}) iss.push({ origin: ${this.rt("lengthOrigin")}(${x}), code: "too_big", maximum: ${cd.maximum}, inclusive: true, input: ${x}, inst: ${err}, continue: ${cont} });`;
      case "length_equals":
        return `if (${x}.length !== ${cd.length}) iss.push(${x}.length > ${cd.length} ? { origin: ${this.rt("lengthOrigin")}(${x}), code: "too_big", maximum: ${cd.length}, inclusive: true, exact: true, input: ${x}, inst: ${err}, continue: ${cont} } : { origin: ${this.rt("lengthOrigin")}(${x}), code: "too_small", minimum: ${cd.length}, inclusive: true, exact: true, input: ${x}, inst: ${err}, continue: ${cont} });`;
      case "string_format": {
        if (cd.format !== "regex" || !(cd.pattern instanceof RegExp)) {
          throw new UnsupportedSchemaError(path, `string format "${cd.format}"`);
        }
        const re = this.constant(String(cd.pattern), "P");
        const reset = cd.pattern.global || cd.pattern.sticky ? `${re}.lastIndex = 0; ` : "";
        return `${reset}if (!${re}.test(${x})) iss.push({ origin: "string", code: "invalid_format", format: "regex", input: ${x}, pattern: ${JSON.stringify(String(cd.pattern))}, inst: ${err}, continue: ${cont} });`;
      }
      case "overwrite": {
        const call = OVERWRITES[String(cd.tx)];
        if (!call) throw new UnsupportedSchemaError(path, `overwrite ${String(cd.tx)}`);
        return `${x} = ${x}.${call};`;
      }
      case "custom": {
        if (cd.params !== undefined) throw new UnsupportedSchemaError(path, "refine with params");
        if (check._zod.traits?.has("$ZodType")) {
          // `.refine(fn, params)`: a custom schema run as a check.
          if (!cd.fn || cd.fn.length > 1) throw new UnsupportedSchemaError(path, "refine that reads the payload");
          const fn = this.ruleInstance(cd.fn, path, "refinement");
          const p = lit(cd.path ?? [], path);
          return `if (!${fn}(${x})) iss.push({ code: "custom", input: ${x}, inst: ${err}, path: ${p}, continue: ${cont} });`;
        }
        // `.check(superRefineRule(...))`
        const fn = this.ruleInstance(check, path, "superRefine");
        return `${fn}(${x}, ${this.rt("refinementContext")}(iss, ${x}));`;
      }
      default:
        throw new UnsupportedSchemaError(path, `check "${cd.check}"`);
    }
  }

  /** Code that parses `x` in place with `schema`, issues into `iss`. */
  private use(schema: Schema, x: string, path: string): string {
    const d: Def = schema._zod.def;
    if (d.type && INLINE.has(d.type)) {
      const from = this.next("f");
      const checks = this.checks(schema, x, from, path);
      const body = this.body(schema, x, path);
      return checks ? `{ const ${from} = iss.length; ${body} ${checks} }` : body;
    }
    return `${x} = ${this.fn(schema, path)}(${x}, iss);`;
  }

  /** The parse of `schema` itself, without its checks, on the variable `v`. */
  private body(schema: Schema, v: string, path: string): string {
    const d: Def = schema._zod.def;
    const err = (): string => this.errorFn(d.error, path);
    if (d.coerce) throw new UnsupportedSchemaError(path, `coerced ${d.type}`);
    switch (d.type) {
      case "string":
        return `if (typeof ${v} !== "string") ${this.typeIssue("string", v, err())}`;
      case "number":
        return `if (typeof ${v} !== "number" || !Number.isFinite(${v})) ${this.typeIssue("number", v, err(), `, ...(typeof ${v} === "number" ? { received: Number.isNaN(${v}) ? "NaN" : "Infinity" } : {})`)}`;
      case "boolean":
        return `if (typeof ${v} !== "boolean") ${this.typeIssue("boolean", v, err())}`;
      case "null":
        return `if (${v} !== null) ${this.typeIssue("null", v, err())}`;
      case "never":
        return this.typeIssue("never", v, err());
      case "unknown":
      case "any":
        return "";
      case "enum":
      case "literal": {
        const values: unknown[] = d.type === "enum" ? [...(schema._zod.values ?? [])] : (d.values ?? []);
        const valuesConst = this.constant(lit(values, path), "V");
        const test =
          values.length <= 4
            ? values.map((value) => `${v} !== ${lit(value, path)}`).join(" && ")
            : `!${this.constant(`new Set(${valuesConst})`, "S")}.has(${v})`;
        return `if (${test}) iss.push({ code: "invalid_value", values: ${valuesConst}, input: ${v}, inst: ${err()} });`;
      }
      case "optional": {
        if (schema._zod.traits?.has("$ZodExactOptional")) {
          throw new UnsupportedSchemaError(path, "exactOptional");
        }
        const inner = d.innerType;
        if (!inner) throw new UnsupportedSchemaError(path, "optional without innerType");
        if (inner._zod.optin === "optional") {
          const input = this.next("in");
          const f = this.next("f");
          const fb = this.fallback(inner, path) ? " || true" : "";
          return `const ${input} = ${v}; const ${f} = iss.length; ${this.use(inner, v, path)} if (${input} === undefined && (iss.length > ${f}${fb})) { iss.length = ${f}; ${v} = undefined; }`;
        }
        return `if (${v} !== undefined) { ${this.use(inner, v, path)} }`;
      }
      case "nullable":
        if (!d.innerType) throw new UnsupportedSchemaError(path, "nullable without innerType");
        return `if (${v} !== null) { ${this.use(d.innerType, v, path)} }`;
      case "default": {
        if (!d.innerType) throw new UnsupportedSchemaError(path, "default without innerType");
        // Zod 4 exposes both constant and function defaults through the same getter.
        // Comparing two reads catches random/counter defaults; clock defaults must not be used here.
        const first = d.defaultValue;
        const second = d.defaultValue;
        if (JSON.stringify(first) !== JSON.stringify(second)) throw new UnsupportedSchemaError(path, "default from a function");
        const value = lit(first, path);
        return `if (${v} === undefined) { ${v} = ${value}; } else { ${this.use(d.innerType, v, path)} if (${v} === undefined) ${v} = ${value}; }`;
      }
      case "lazy":
        if (!schema._zod.innerType) throw new UnsupportedSchemaError(path, "lazy without innerType");
        return `${v} = ${this.fn(schema._zod.innerType, path)}(${v}, iss);`;
      case "array": {
        if (!d.element) throw new UnsupportedSchemaError(path, "array without element");
        const n = this.next("n");
        const o = this.next("o");
        const i = this.next("i");
        const x = this.next("x");
        const f = this.next("f");
        return (
          `if (!Array.isArray(${v})) { ${this.typeIssue("array", v, err())} } else { const ${n} = ${v}.length; const ${o} = new Array(${n}); ` +
          `for (let ${i} = 0; ${i} < ${n}; ${i}++) { let ${x} = ${v}[${i}]; const ${f} = iss.length; ${this.use(d.element, x, `${path}[]`)} if (iss.length > ${f}) ${this.rt("prefix")}(iss, ${f}, ${i}); ${o}[${i}] = ${x}; } ${v} = ${o}; }`
        );
      }
      case "object":
        return this.objectBody(schema, v, path, err);
      case "record":
        return this.recordBody(schema, v, path, err);
      case "tuple":
        return this.tupleBody(schema, v, path, err);
      case "union":
        return this.unionBody(schema, v, path, err);
      case "intersection": {
        if (!d.left || !d.right) throw new UnsupportedSchemaError(path, "intersection without left/right");
        const li = this.next("li");
        const ri = this.next("ri");
        return `{ const ${li}: RawIssue[] = []; const ${ri}: RawIssue[] = []; const l = ${this.fn(d.left, `${path}&`)}(${v}, ${li}); const r = ${this.fn(d.right, `${path}&`)}(${v}, ${ri}); ${v} = ${this.rt("intersect")}(iss, l, ${li}, r, ${ri}, ${v}); }`;
      }
      case "pipe": {
        if (schema._zod.traits?.has("$ZodCodec")) {
          throw new UnsupportedSchemaError(path, "codec");
        }
        if (!d.in || !d.out) throw new UnsupportedSchemaError(path, "pipe without in/out");
        const f = this.next("f");
        return `const ${f} = iss.length; ${this.use(d.in, v, `${path}.in`)} if (iss.length === ${f}) { ${this.use(d.out, v, `${path}.out`)} }`;
      }
      case "transform": {
        if (!d.transform || d.transform.length > 1) throw new UnsupportedSchemaError(path, "transform that reads the payload");
        return `${v} = ${this.ruleInstance(d.transform, path, "transform")}(${v});`;
      }
      default:
        throw new UnsupportedSchemaError(path, String(d.type));
    }
  }

  private objectBody(schema: Schema, v: string, path: string, err: () => string): string {
    const d: Def = schema._zod.def;
    const o = this.next("o");
    const x = this.next("x");
    let code = `if (typeof ${v} !== "object" || ${v} === null || Array.isArray(${v})) { ${this.typeIssue("object", v, err())} } else { const ${o}: Record<string, unknown> = {}; let ${x};`;
    const shape: Record<string, Schema> = d.shape ?? {};
    for (const [key, field] of Object.entries(shape)) {
      const k = JSON.stringify(key);
      const optin = field._zod.optin === "optional";
      const optout = field._zod.optout === "optional";
      const f = this.next("f");
      code += `${x} = ${v}[${k}]; { const ${f} = iss.length; ${this.use(field, x, `${path}.${key}`)}`;
      if (optin && optout) {
        code += `if (iss.length > ${f}) { if (${k} in ${v}) ${this.rt("prefix")}(iss, ${f}, ${k}); else iss.length = ${f}; } if (${x} === undefined) { if (${k} in ${v}) ${o}[${k}] = undefined; } else ${o}[${k}] = ${x}; }`;
      } else if (!optin) {
        code += `if (iss.length > ${f}) ${this.rt("prefix")}(iss, ${f}, ${k}); else if (!(${k} in ${v})) iss.push({ code: "invalid_type", expected: "nonoptional", input: undefined, path: [${k}] }); if (${k} in ${v}) ${o}[${k}] = ${x}; }`;
      } else {
        code += `if (iss.length > ${f}) ${this.rt("prefix")}(iss, ${f}, ${k}); if (${x} === undefined) { if (${k} in ${v}) ${o}[${k}] = undefined; } else ${o}[${k}] = ${x}; }`;
      }
    }
    if (d.catchall) {
      const keys = this.constant(`new Set(${lit(Object.keys(shape), path)})`, "K");
      const t = d.catchall._zod.def.type;
      const catchallHasChecks = Boolean(d.catchall._zod.def.checks?.length || d.catchall._zod.traits?.has("$ZodCheck"));
      const k = this.next("k");
      code += `for (const ${k} in ${v}) { if (${k} === "__proto__" || ${keys}.has(${k})) continue;`;
      if (t === "never" && !catchallHasChecks) {
        const un = this.next("un");
        code = code.replace(`for (const ${k} in`, `const ${un}: string[] = []; for (const ${k} in`);
        code += `${un}.push(${k}); } if (${un}.length) iss.push({ code: "unrecognized_keys", keys: ${un}, input: ${v}, inst: ${err()} });`;
      } else if ((t === "unknown" || t === "any") && !catchallHasChecks) {
        code += `${o}[${k}] = ${v}[${k}]; }`;
      } else {
        const cx = this.next("x");
        const f = this.next("f");
        code += `let ${cx} = ${v}[${k}]; const ${f} = iss.length; ${this.use(d.catchall, cx, `${path}.*`)} if (iss.length > ${f}) ${this.rt("prefix")}(iss, ${f}, ${k}); ${o}[${k}] = ${cx}; }`;
      }
    }
    return `${code} ${v} = ${o}; }`;
  }

  private recordBody(schema: Schema, v: string, path: string, err: () => string): string {
    const d: Def = schema._zod.def;
    if (!d.keyType || !d.valueType) throw new UnsupportedSchemaError(path, "record without keyType/valueType");
    if (d.keyType._zod.values) throw new UnsupportedSchemaError(path, "record with an enum or literal key");
    if (d.mode === "loose") throw new UnsupportedSchemaError(path, "loose record");
    const keyFn = this.fn(d.keyType, `${path}.key`);
    const o = this.next("o");
    const k = this.next("k");
    const ki = this.next("ki");
    const kr = this.next("kr");
    const x = this.next("x");
    const f = this.next("f");
    const num = this.constant(String(/^-?\d+(?:\.\d+)?$/), "P");
    return (
      `if (!${this.rt("isPlainObject")}(${v})) { ${this.typeIssue("record", v, err())} } else { const ${o}: Record<PropertyKey, unknown> = {}; ` +
      `for (const ${k} of Reflect.ownKeys(${v})) { if (${k} === "__proto__" || !Object.prototype.propertyIsEnumerable.call(${v}, ${k})) continue; ` +
      `let ${ki}: RawIssue[] = []; let ${kr} = ${keyFn}(${k}, ${ki}); ` +
      `if (${ki}.length && typeof ${k} === "string" && ${num}.test(${k})) { const ri: RawIssue[] = []; const rr = ${keyFn}(Number(${k}), ri); if (ri.length === 0) { ${ki} = ri; ${kr} = rr; } } ` +
      `if (${ki}.length) { iss.push({ code: "invalid_key", origin: "record", issues: ${ki}.map(${this.rt("finalizeIssue")}), input: ${k}, path: [${k}], inst: ${err()} }); continue; } ` +
      `let ${x} = (${v} as Record<PropertyKey, unknown>)[${k}]; const ${f} = iss.length; ${this.use(d.valueType, x, `${path}.value`)} if (iss.length > ${f}) ${this.rt("prefix")}(iss, ${f}, ${k}); ${o}[${kr}] = ${x}; } ${v} = ${o}; }`
    );
  }

  private tupleBody(schema: Schema, v: string, path: string, err: () => string): string {
    const d: Def = schema._zod.def;
    const items: Schema[] = d.items ?? [];
    const optStart = (key: "optin" | "optout"): number => {
      for (let i = items.length - 1; i >= 0; i--) {
        const item = items[i];
        if (item && item._zod[key] !== "optional") return i + 1;
      }
      return 0;
    };
    const optinStart = optStart("optin");
    const optoutStart = optStart("optout");
    const o = this.next("o");
    let code = `if (!Array.isArray(${v})) { iss.push({ input: ${v}, inst: ${err()}, expected: "tuple", code: "invalid_type" }); } else { const ${o}: unknown[] = []; let ok = true;`;
    if (!d.rest) {
      code += `if (${v}.length < ${optinStart}) { iss.push({ code: "too_small", minimum: ${optinStart}, inclusive: true, input: ${v}, inst: ${err()}, origin: "array" }); ok = false; } else if (${v}.length > ${items.length}) iss.push({ code: "too_big", maximum: ${items.length}, inclusive: true, input: ${v}, inst: ${err()}, origin: "array" });`;
    }
    code += `if (ok) { const rs: [unknown, RawIssue[]][] = [];`;
    items.forEach((item, i) => {
      const ri = this.next("ri");
      code += `{ const ${ri}: RawIssue[] = []; rs.push([${this.fn(item, `${path}[${i}]`)}(${v}[${i}], ${ri}), ${ri}]); }`;
    });
    if (d.rest) {
      const restFn = this.fn(d.rest, `${path}[...]`);
      code += `for (let i = ${items.length}; i < ${v}.length; i++) { const ri: RawIssue[] = []; ${o}[i] = ${restFn}(${v}[i], ri); if (ri.length) { ${this.rt("prefix")}(ri, 0, i); iss.push(...ri); } }`;
    }
    const outOpt = lit(items.map((item) => item._zod.optout === "optional"), path);
    code +=
      `for (let i = 0; i < ${items.length}; i++) { const [rv, ri] = rs[i]!; if (ri.length) { if (!(i < ${v}.length) && i >= ${optoutStart}) { ${o}.length = i; break; } ${this.rt("prefix")}(ri, 0, i); iss.push(...ri); } ${o}[i] = rv; }` +
      `const outOpt = ${outOpt}; for (let i = ${o}.length - 1; i >= ${v}.length; i--) { if (outOpt[i] && ${o}[i] === undefined) ${o}.length = i; else break; }` +
      ` } ${v} = ${o}; }`;
    return code;
  }

  private unionBody(schema: Schema, v: string, path: string, err: () => string): string {
    const d: Def = schema._zod.def;
    const options: Schema[] = d.options ?? [];
    if (d.inclusive === false && d.discriminator === undefined) throw new UnsupportedSchemaError(path, "exclusive union");
    if (d.discriminator !== undefined) {
      if (d.unionFallback) throw new UnsupportedSchemaError(path, "discriminated union with unionFallback");
      const map = new Map<unknown, Schema>();
      options.forEach((option, index) => {
        const values = option._zod.propValues?.[d.discriminator ?? ""];
        if (!values || values.size === 0) throw new UnsupportedSchemaError(`${path}|${index}`, "discriminated union option without a discriminator value");
        for (const value of values) {
          if (map.has(value)) throw new Error(`Duplicate discriminator value ${JSON.stringify(value)} at ${path}`);
          map.set(value, option);
        }
      });
      let code = `if (typeof ${v} !== "object" || ${v} === null || Array.isArray(${v})) { iss.push({ code: "invalid_type", expected: "object", input: ${v}, inst: ${err()} }); } else switch ((${v} as Record<string, unknown>)[${JSON.stringify(d.discriminator)}]) {`;
      options.forEach((option, index) => {
        const cases = [...map].filter(([, o]) => o === option).map(([value]) => `case ${lit(value, path)}:`);
        if (cases.length) code += `${cases.join(" ")} ${v} = ${this.fn(option, `${path}|${index}`)}(${v}, iss); break;`;
      });
      const keys = this.constant(lit([...map.keys()], path), "V");
      code += `default: iss.push({ code: "invalid_union", errors: [], note: "No matching discriminator", discriminator: ${JSON.stringify(d.discriminator)}, options: ${keys}, input: ${v}, path: [${JSON.stringify(d.discriminator)}], inst: ${err()} }); }`;
      return code;
    }
    if (options.length === 1) {
      const only = options[0];
      if (only) return `${v} = ${this.fn(only, `${path}|0`)}(${v}, iss);`;
    }
    options.forEach((option, index) => {
      if (this.reachesPipe(option)) throw new UnsupportedSchemaError(`${path}|${index}`, "union option that is a pipe");
    });
    const rs = this.next("rs");
    const ok = this.next("ok");
    let code = `{ const ${rs}: { value: unknown; issues: RawIssue[] }[] = []; let ${ok} = false;`;
    options.forEach((option, index) => {
      const oi = this.next("oi");
      const r = this.next("r");
      const run = `const ${oi}: RawIssue[] = []; const ${r} = ${this.fn(option, `${path}|${index}`)}(${v}, ${oi}); if (${oi}.length === 0) { ${v} = ${r}; ${ok} = true; } else ${rs}.push({ value: ${r}, issues: ${oi} });`;
      code += index === 0 ? `{ ${run} }` : `if (!${ok}) { ${run} }`;
    });
    code +=
      `if (!${ok}) { const na = ${rs}.filter((r) => !${this.rt("aborted")}(r.issues, 0)); if (na.length === 1) { ${v} = na[0]!.value; iss.push(...na[0]!.issues); }` +
      ` else iss.push({ code: "invalid_union", input: ${v}, inst: ${err()}, errors: ${rs}.map((r) => r.issues.map(${this.rt("finalizeIssue")})) }); } }`;
    return code;
  }

  /** The name of the function that parses `schema`. */
  fn(schema: Schema, path: string): string {
    const existing = this.names.get(schema);
    if (existing) return existing;
    const name = `p${this.names.size}`;
    this.names.set(schema, name);
    const index = this.functions.length;
    this.functions.push("");
    const from = "from";
    const body = this.body(schema, "v", path);
    const checks = this.checks(schema, "v", from, path);
    const param = /\biss\b/.test(body + checks) ? "iss" : "_iss";
    this.functions[index] = `function ${name}(v: any, ${param}: RawIssue[]): any {${checks ? ` const ${from} = iss.length;` : ""} ${body} ${checks} return v; }`;
    return name;
  }

  render(moduleName: string, exports: { name: string; fn: string }[]): string {
    const ruleLines = [...this.ruleImports]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([file, names]) => `import { ${[...names].sort().join(", ")} } from "../schema-rules/${file}.js";`);
    const runtime = [...this.runtimeImports].sort((a, b) => a.replace("type ", "").localeCompare(b.replace("type ", "")));
    const facades = exports.map(
      ({ name, fn }) =>
        `export const ${name}: SchemaCheck<z.input<typeof source.${name}>, z.output<typeof source.${name}>> = /* @__PURE__ */ schemaCheck(${fn});`
    );
    return [
      `// Generated by packages/protocol/scripts/generate-schema-checks.ts from src/api-schemas/${moduleName}.ts.`,
      "// Do not edit. Run `npm run generate:schema-checks`. See docs/schema-checks.md.",
      "/* eslint-disable */",
      "// oxlint-disable",
      'import type { z } from "zod";',
      `import type * as source from "../api-schemas/${moduleName}.js";`,
      `import { ${runtime.join(", ")} } from "./runtime.js";`,
      ...ruleLines,
      "",
      ...this.consts,
      "",
      ...this.functions,
      "",
      ...facades,
      ""
    ].join("\n");
  }
}

/** The generated source of one module. Throws UnsupportedSchemaError. */
export function generateModule(moduleName: string, mod: Record<string, unknown>, names: readonly string[]): string {
  const emitter = new ModuleEmitter();
  const exports = names.map((name) => {
    const schema = mod[name] as Schema | undefined;
    if (!schema?._zod) throw new Error(`${moduleName}.${name} is not a zod schema`);
    return { name, fn: emitter.fn(schema, `${moduleName}.${name}`) };
  });
  return emitter.render(moduleName, exports);
}

/** Generate one schema alone, for tests of the generator. */
export function generateSchema(schema: unknown): string {
  return generateModule("test", { schema }, ["schema"]);
}

function main(): void {
  const check = process.argv.includes("--check");
  const drift: string[] = [];
  mkdirSync(OUT_DIR, { recursive: true });
  for (const [moduleName, { module, names }] of Object.entries(COMPILED_SCHEMAS)) {
    const source = generateModule(moduleName, module as Record<string, unknown>, names);
    const file = join(OUT_DIR, `${moduleName}.ts`);
    let current: string | undefined;
    try {
      current = readFileSync(file, "utf8");
    } catch {
      current = undefined;
    }
    if (check) {
      if (current !== source) drift.push(file);
    } else if (current !== source) {
      writeFileSync(file, source);
      console.log(`wrote ${file}`);
    }
  }
  if (drift.length) {
    console.error(`Compiled schema checks are out of date. Run \`npm run generate:schema-checks\`:\n${drift.join("\n")}`);
    process.exit(1);
  }
  if (check) console.log("Compiled schema checks are up to date.");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
