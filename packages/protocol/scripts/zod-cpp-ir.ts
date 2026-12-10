/**
 * Target-agnostic Zod v4 `_zod.def` walker producing a C++20 IR + field
 * constraint metadata.
 *
 * Extracted from the timeline Zod-to-C++ generator (`feat/music-mode`) so
 * multiple native C++ surfaces (portable Qt-free `native/game`, Qt6
 * `native/timeline`, and schema-driven reflection) share one walker and
 * strict gate policy.
 *
 * Policy:
 * - `.refine` / `.superRefine` (validation-only): recorded in `skippedRefinements`.
 * - `.trim()` (`overwrite` on string): mapped to `trim: true` on string IR.
 * - `z.json()` (`lazy`): mapped to `jsonValue`; general recursive `z.lazy()` is supported.
 * - `z.strictObject()` (`catchall.type === "never"`): recorded as `isStrict: true`.
 * - `z.record()` with string keys: mapped to typed `{ kind: "map", value }` when
 *   `typedRecords` is enabled (default `true`).
 * - Strict gate: records blocking findings on `.transform`, `.preprocess`,
 *   non-trim `overwrite`, or unknown Zod def/check kinds unless annotated with
 *   `.meta({ cpp: { ... } })`.
 */

export const SUPPORTED_DEF_TYPES = [
  "object",
  "array",
  "optional",
  "nullable",
  "default",
  "union",
  "string",
  "number",
  "boolean",
  "literal",
  "enum",
  "record",
  "tuple",
  "unknown",
  "lazy"
] as const;

export const SUPPORTED_CHECK_TYPES = [
  "greater_than",
  "less_than",
  "min_length",
  "max_length",
  "length_equals",
  "number_format",
  "string_format"
] as const;

const SUPPORTED_DEF_TYPE_SET: ReadonlySet<string> = new Set(SUPPORTED_DEF_TYPES);
const SUPPORTED_CHECK_TYPE_SET: ReadonlySet<string> = new Set(SUPPORTED_CHECK_TYPES);

export interface CppMetaAnnotation {
  fn?: string;
  fromJson?: string;
  toJson?: string;
  validate?: string;
  type?: string;
}

export interface UnsupportedNodeFinding {
  path: string;
  schemaName: string;
  kind:
    | "unknown_def"
    | "transform"
    | "preprocess"
    | "overwrite"
    | "unknown_check";
  defType: string;
  detail: string;
}

export interface SkippedRefinement {
  path: string;
  schemaName: string;
  defType: string;
  kind: "refine" | "superRefine";
  index: number;
}

export interface FieldConstraints {
  min?: number;
  minExclusive?: boolean;
  max?: number;
  maxExclusive?: boolean;
  minLength?: number;
  maxLength?: number;
  exactLength?: number;
  isInt?: boolean;
  pattern?: string;
}

export interface EnumEntry {
  cppName: string;
  jsonValue: string;
}

export interface EnumDecl {
  name: string;
  entries: EnumEntry[];
}

export interface FieldDecl {
  jsonKey: string;
  cppName: string;
  optional: boolean;
  nullable: boolean;
  sharedCollection: boolean;
  nonOptionalBitIndex?: number;
  hasDefault: boolean;
  defaultValue?: unknown;
  constraints: FieldConstraints;
  typeNode: TypeIR;
}

export interface StructDecl {
  name: string;
  fields: FieldDecl[];
  nonOptionalCount: number;
  isPassthrough: boolean;
  isStrict: boolean;
  customMeta?: CppMetaAnnotation;
}

export interface VariantDecl {
  name: string;
  discriminator?: string;
  options: Array<{
    discriminatorValue?: string | number | boolean;
    typeNode: TypeIR;
  }>;
}

export type TypeDecl =
  | { kind: "struct"; decl: StructDecl }
  | { kind: "variant"; decl: VariantDecl };

export type TypeIR =
  | { kind: "string"; literal?: string; trim?: boolean }
  | { kind: "number"; isInt: boolean; literal?: number }
  | { kind: "boolean"; literal?: boolean }
  | { kind: "enum"; name: string }
  | { kind: "struct"; name: string }
  | { kind: "indirect"; name: string }
  | { kind: "variant"; name: string }
  | { kind: "array"; element: TypeIR; shared: boolean }
  | { kind: "map"; value: TypeIR }
  | { kind: "tuple"; items: TypeIR[] }
  | { kind: "jsonValue" }
  | { kind: "nullable"; inner: TypeIR }
  | { kind: "custom"; cppType?: string; meta: CppMetaAnnotation };

export interface WalkOptions {
  /** Named schemas for stable C++ struct/enum/variant naming. */
  namedSchemas?: ReadonlyMap<unknown, string>;
  /** Collection field names wrapped in `std::shared_ptr<const std::vector<T>>`. */
  sharedCollectionFields?: ReadonlySet<string>;
  /** Emit typed `{ kind: "map", value }` for string-keyed `z.record()`. Default `true`. */
  typedRecords?: boolean;
  /**
   * Unwrap `z.preprocess(fn, outSchema)` (`pipe(transform -> out)`) to `outSchema`
   * instead of flagging a finding. Use when a separate strict validator runs
   * preprocessing before decoding into C++ structs. Default `false`.
   */
  unwrapPreprocess?: boolean;
}

export interface WalkResult {
  enums: EnumDecl[];
  structs: StructDecl[];
  variants: VariantDecl[];
  decls: TypeDecl[];
  findings: UnsupportedNodeFinding[];
  skippedRefinements: SkippedRefinement[];
}

interface ZodCheckDefLike {
  check?: string;
  type?: string;
  format?: string;
  value?: unknown;
  inclusive?: boolean;
  minimum?: number;
  maximum?: number;
  length?: number;
  pattern?: RegExp | string;
  fn?: unknown;
  tx?: unknown;
}

interface ZodDefLike {
  type: string;
  shape?: Record<string, ZodSchemaLike>;
  catchall?: ZodSchemaLike;
  element?: ZodSchemaLike;
  innerType?: ZodSchemaLike;
  defaultValue?: unknown;
  options?: ZodSchemaLike[];
  discriminator?: string;
  values?: unknown[];
  entries?: Record<string, string | number>;
  items?: ZodSchemaLike[];
  rest?: ZodSchemaLike | null;
  keyType?: ZodSchemaLike;
  valueType?: ZodSchemaLike;
  in?: ZodSchemaLike;
  out?: ZodSchemaLike;
  getter?: () => ZodSchemaLike;
  checks?: Array<{ _zod?: { def?: ZodCheckDefLike } }>;
}

interface ZodSchemaLike {
  _zod: { def: ZodDefLike };
  meta?: () => Record<string, unknown> | undefined;
}

const CPP_KEYWORDS = new Set([
  "alignas", "alignof", "and", "and_eq", "asm", "auto", "bitand", "bitor",
  "bool", "break", "case", "catch", "char", "char8_t", "char16_t", "char32_t",
  "class", "compl", "concept", "const", "consteval", "constexpr", "constinit",
  "const_cast", "continue", "co_await", "co_return", "co_yield", "decltype",
  "default", "delete", "do", "double", "dynamic_cast", "else", "enum",
  "explicit", "export", "extern", "false", "float", "for", "friend", "goto",
  "if", "inline", "int", "long", "mutable", "namespace", "new", "noexcept",
  "not", "not_eq", "nullptr", "operator", "or", "or_eq", "private",
  "protected", "public", "register", "reinterpret_cast", "requires", "return",
  "short", "signed", "sizeof", "static", "static_assert", "static_cast",
  "struct", "switch", "template", "this", "thread_local", "throw", "true",
  "try", "typedef", "typeid", "typename", "union", "unsigned", "using",
  "virtual", "void", "volatile", "wchar_t", "while", "xor", "xor_eq"
]);

const RESERVED_MEMBER_NAMES = new Set([
  "extras",
  "omittedFields_",
  "fromJson",
  "toJson"
]);

export function isZodSchema(value: unknown): value is ZodSchemaLike {
  return (
    typeof value === "object" &&
    value !== null &&
    "_zod" in value &&
    typeof (value as { _zod?: { def?: unknown } })._zod?.def === "object" &&
    (value as { _zod?: { def?: unknown } })._zod?.def !== null
  );
}

export function toPascalCase(input: string): string {
  return input
    .replace(/[^a-zA-Z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("");
}

export function toCppIdentifier(name: string): string {
  const cleaned = name.replace(/[^a-zA-Z0-9_]/g, "_");
  const prefixed = /^[0-9]/.test(cleaned) ? `_${cleaned}` : cleaned;
  if (CPP_KEYWORDS.has(prefixed) || RESERVED_MEMBER_NAMES.has(prefixed)) {
    return `${prefixed}_`;
  }
  return prefixed;
}

export function cppStringLiteral(value: string): string {
  return JSON.stringify(value);
}

export function formatDouble(value: number): string {
  if (!Number.isFinite(value)) return "0.0";
  const s = String(value);
  return s.includes(".") || s.includes("e") || s.includes("E") ? s : `${s}.0`;
}

export function buildNameMapFromModules(
  modules: ReadonlyArray<Record<string, unknown>>
): Map<unknown, string> {
  const map = new Map<unknown, string>();
  for (const mod of modules) {
    for (const key of Object.keys(mod).sort()) {
      const value = mod[key];
      if (isZodSchema(value) && !map.has(value)) {
        map.set(value, toPascalCase(key));
      }
    }
  }
  return map;
}

function getCppMeta(schema: ZodSchemaLike): CppMetaAnnotation | undefined {
  const raw = typeof schema.meta === "function" ? schema.meta() : undefined;
  if (!raw || typeof raw !== "object" || !("cpp" in raw)) return undefined;
  const cpp = (raw as { cpp?: unknown }).cpp;
  if (!cpp || typeof cpp !== "object") return undefined;
  const rec = cpp as Record<string, unknown>;
  const hasFn =
    typeof rec.fn === "string" ||
    typeof rec.fromJson === "string" ||
    typeof rec.validate === "string";
  if (!hasFn) return undefined;
  return {
    fn: typeof rec.fn === "string" ? rec.fn : undefined,
    fromJson: typeof rec.fromJson === "string" ? rec.fromJson : undefined,
    toJson: typeof rec.toJson === "string" ? rec.toJson : undefined,
    validate: typeof rec.validate === "string" ? rec.validate : undefined,
    type: typeof rec.type === "string" ? rec.type : undefined
  };
}

function toEnumBaseName(value: string): string {
  const expanded = value
    .replace(/#/g, " Sharp ")
    .replace(/\+/g, " Plus ");
  const pascal = toPascalCase(expanded);
  if (!pascal) return "Empty";
  const prefixed = /^[0-9]/.test(pascal) ? `V_${pascal}` : pascal;
  return CPP_KEYWORDS.has(prefixed) ? `${prefixed}_` : prefixed;
}

function buildEnumEntries(values: string[]): EnumEntry[] {
  const used = new Set<string>();
  const entries: EnumEntry[] = [];
  for (const jsonValue of values) {
    const base = toEnumBaseName(jsonValue);
    let cppName = base;
    let suffix = 2;
    while (used.has(cppName)) {
      cppName = `${base}_${suffix++}`;
    }
    used.add(cppName);
    entries.push({ cppName, jsonValue });
  }
  return entries;
}

function isIntegerNumberDef(def: ZodDefLike): boolean {
  if (!Array.isArray(def.checks)) return false;
  return def.checks.some(
    (c) =>
      c?._zod?.def?.check === "number_format" &&
      (c._zod.def.format === "safeint" ||
        c._zod.def.format === "int32" ||
        c._zod.def.format === "uint32")
  );
}

function isTrimOverwriteCheck(def: ZodDefLike, cdef: ZodCheckDefLike): boolean {
  if (def.type !== "string" || cdef.check !== "overwrite" || typeof cdef.tx !== "function") {
    return false;
  }
  const normalized = String(cdef.tx).replace(/\s+/g, "");
  return /^\(?([a-zA-Z_$][\w$]*)\)?=>\1\.trim\(\)$/.test(normalized);
}

function hasTrimOverwriteCheck(def: ZodDefLike): boolean {
  if (!Array.isArray(def.checks)) return false;
  return def.checks.some((c) => {
    const cdef = c?._zod?.def;
    return cdef ? isTrimOverwriteCheck(def, cdef) : false;
  });
}

function extractConstraints(def: ZodDefLike): FieldConstraints {
  const out: FieldConstraints = {};
  if (!Array.isArray(def.checks)) return out;
  for (const check of def.checks) {
    const cdef = check?._zod?.def;
    if (!cdef?.check) continue;
    switch (cdef.check) {
      case "greater_than":
        if (typeof cdef.value === "number" && Number.isFinite(cdef.value)) {
          out.min = cdef.value;
          out.minExclusive = cdef.inclusive === false;
        }
        break;
      case "less_than":
        if (typeof cdef.value === "number" && Number.isFinite(cdef.value)) {
          out.max = cdef.value;
          out.maxExclusive = cdef.inclusive === false;
        }
        break;
      case "min_length":
        if (typeof cdef.minimum === "number") out.minLength = cdef.minimum;
        break;
      case "max_length":
        if (typeof cdef.maximum === "number") out.maxLength = cdef.maximum;
        break;
      case "length_equals":
        if (typeof cdef.length === "number") out.exactLength = cdef.length;
        break;
      case "number_format":
        if (
          cdef.format === "safeint" ||
          cdef.format === "int32" ||
          cdef.format === "uint32"
        ) {
          out.isInt = true;
        }
        break;
      case "string_format":
        if (cdef.format === "regex" && cdef.pattern !== undefined) {
          out.pattern = cdef.pattern instanceof RegExp ? cdef.pattern.source : String(cdef.pattern);
        }
        break;
    }
  }
  return out;
}

function isZodJsonLazy(schema: ZodSchemaLike): boolean {
  const def = schema._zod.def;
  if (def.type !== "lazy" || typeof def.getter !== "function") return false;
  const inner = def.getter();
  if (!isZodSchema(inner) || inner._zod.def.type !== "union") return false;
  const opts = inner._zod.def.options ?? [];
  if (opts.length !== 6) return false;
  const types = new Set(opts.map((o) => o._zod.def.type));
  if (
    !types.has("string") ||
    !types.has("number") ||
    !types.has("boolean") ||
    !types.has("null") ||
    !types.has("array") ||
    !types.has("record")
  ) {
    return false;
  }
  const arrOpt = opts.find((o) => o._zod.def.type === "array");
  const recOpt = opts.find((o) => o._zod.def.type === "record");
  return (
    arrOpt?._zod.def.element === schema &&
    recOpt?._zod.def.valueType === schema
  );
}

function isStringLikeKey(schema: ZodSchemaLike | undefined): boolean {
  if (!schema) return true;
  const t = schema._zod.def.type;
  return t === "string" || t === "enum" || t === "literal";
}

function extractDiscriminatorValue(
  option: ZodSchemaLike,
  discriminator: string | undefined
): string | number | boolean | undefined {
  if (!discriminator) return undefined;
  const def = option._zod.def;
  if (def.type !== "object" || !def.shape) return undefined;
  const field = def.shape[discriminator];
  if (!field) return undefined;
  let cursor = field;
  while (
    (cursor._zod.def.type === "default" || cursor._zod.def.type === "optional") &&
    cursor._zod.def.innerType
  ) {
    cursor = cursor._zod.def.innerType;
  }
  if (cursor._zod.def.type !== "literal") return undefined;
  const val = cursor._zod.def.values?.[0];
  if (typeof val === "string" || typeof val === "number" || typeof val === "boolean") {
    return val;
  }
  return undefined;
}

function inferOptionHint(
  option: ZodSchemaLike,
  parentName: string,
  discriminator: string | undefined,
  index: number
): string {
  const disc = extractDiscriminatorValue(option, discriminator);
  if (disc !== undefined) {
    return `${parentName}${toPascalCase(String(disc))}`;
  }
  return `${parentName}Option${index}`;
}

export function getStructLiteralFields(
  s: StructDecl
): Array<{ jsonKey: string; value: string | number | boolean }> {
  const res: Array<{ jsonKey: string; value: string | number | boolean }> = [];
  for (const f of s.fields) {
    if (f.optional || f.nullable) continue;
    if (f.typeNode.kind === "string" && f.typeNode.literal !== undefined) {
      res.push({ jsonKey: f.jsonKey, value: f.typeNode.literal });
    } else if (f.typeNode.kind === "number" && f.typeNode.literal !== undefined) {
      res.push({ jsonKey: f.jsonKey, value: f.typeNode.literal });
    } else if (f.typeNode.kind === "boolean" && f.typeNode.literal !== undefined) {
      res.push({ jsonKey: f.jsonKey, value: f.typeNode.literal });
    }
  }
  return res;
}

export function walkZodSchema(
  roots: Array<{ name: string; schema: unknown }>,
  options: WalkOptions = {}
): WalkResult {
  const namedSchemas = options.namedSchemas ?? new Map<unknown, string>();
  const sharedFields = options.sharedCollectionFields ?? new Set<string>();
  const typedRecords = options.typedRecords ?? true;
  const unwrapPreprocess = options.unwrapPreprocess ?? false;

  const enums: EnumDecl[] = [];
  const structs: StructDecl[] = [];
  const variants: VariantDecl[] = [];
  const decls: TypeDecl[] = [];
  const findings: UnsupportedNodeFinding[] = [];
  const skippedRefinements: SkippedRefinement[] = [];

  const enumBySchema = new Map<ZodSchemaLike, EnumDecl>();
  const structBySchema = new Map<ZodSchemaLike, string>();
  const variantBySchema = new Map<ZodSchemaLike, string>();
  const lazyInnerCache = new Map<ZodSchemaLike, ZodSchemaLike>();
  const activeLazy = new Set<ZodSchemaLike>();
  const activeStructNames = new Set<string>();
  const usedNames = new Set<string>();
  const auditedSchemas = new Set<ZodSchemaLike>();

  function allocateName(preferred: string): string {
    const base = toPascalCase(preferred) || "Anon";
    if (!usedNames.has(base)) {
      usedNames.add(base);
      return base;
    }
    let idx = 2;
    while (usedNames.has(`${base}${idx}`)) idx++;
    const candidate = `${base}${idx}`;
    usedNames.add(candidate);
    return candidate;
  }

  function schemaLabel(schema: ZodSchemaLike, fallback: string): string {
    return namedSchemas.get(schema) ?? fallback;
  }

  function inspectNodeGate(schema: ZodSchemaLike, path: string): CppMetaAnnotation | undefined {
    const def = schema._zod.def;
    const meta = getCppMeta(schema);

    if (auditedSchemas.has(schema)) {
      return meta;
    }
    auditedSchemas.add(schema);

    const label = schemaLabel(schema, "(anon)");

    if (def.type === "pipe") {
      const inType = def.in?._zod?.def?.type;
      const outType = def.out?._zod?.def?.type;
      if (unwrapPreprocess && !meta && inType === "transform" && def.out) {
        return undefined;
      }
      if (!meta) {
        if (inType === "transform") {
          findings.push({
            path,
            schemaName: label,
            kind: "preprocess",
            defType: "pipe(transform->schema)",
            detail: "z.preprocess() requires .meta({ cpp: { ... } })"
          });
        } else if (outType === "transform") {
          findings.push({
            path,
            schemaName: label,
            kind: "transform",
            defType: "pipe(schema->transform)",
            detail: ".transform() requires .meta({ cpp: { ... } })"
          });
        } else {
          findings.push({
            path,
            schemaName: label,
            kind: "unknown_def",
            defType: "pipe",
            detail: `z.pipe(${inType ?? "?"} -> ${outType ?? "?"}) requires .meta({ cpp: { ... } })`
          });
        }
      }
      return meta;
    }

    if (def.type === "transform") {
      if (!meta) {
        findings.push({
          path,
          schemaName: label,
          kind: "transform",
          defType: "transform",
          detail: "z.transform() requires .meta({ cpp: { ... } })"
        });
      }
      return meta;
    }

    if (!SUPPORTED_DEF_TYPE_SET.has(def.type)) {
      if (!meta) {
        findings.push({
          path,
          schemaName: label,
          kind: "unknown_def",
          defType: def.type,
          detail: `Unsupported Zod def.type "${def.type}" requires .meta({ cpp: { ... } })`
        });
      }
      return meta;
    }

    if (Array.isArray(def.checks)) {
      let customCheckOrdinal = 0;
      for (const check of def.checks) {
        const cdef = check?._zod?.def;
        const checkKind = cdef?.check;
        if (!checkKind) continue;
        if (SUPPORTED_CHECK_TYPE_SET.has(checkKind)) continue;
        if (isTrimOverwriteCheck(def, cdef)) continue;
        if (meta) continue;

        if (checkKind === "custom") {
          customCheckOrdinal++;
          skippedRefinements.push({
            path,
            schemaName: label,
            defType: def.type,
            kind: cdef.fn ? "refine" : "superRefine",
            index: customCheckOrdinal
          });
        } else if (checkKind === "overwrite") {
          const txText = cdef.tx
            ? String(cdef.tx).replace(/\s+/g, " ").slice(0, 80)
            : "overwrite";
          findings.push({
            path,
            schemaName: label,
            kind: "overwrite",
            defType: def.type,
            detail: `Unsupported overwrite check (${txText}) requires .meta({ cpp: { ... } })`
          });
        } else {
          findings.push({
            path,
            schemaName: label,
            kind: "unknown_check",
            defType: def.type,
            detail: `Unsupported check "${checkKind}"`
          });
        }
      }
    }

    return meta;
  }

  function walkType(schema: ZodSchemaLike, path: string, hint: string, shared: boolean): TypeIR {
    const meta = inspectNodeGate(schema, path);
    const def = schema._zod.def;

    if (
      meta &&
      (def.type === "pipe" || def.type === "transform" || !SUPPORTED_DEF_TYPE_SET.has(def.type))
    ) {
      return {
        kind: "custom",
        cppType: meta.type,
        meta
      };
    }

    if (
      unwrapPreprocess &&
      !meta &&
      def.type === "pipe" &&
      def.in?._zod?.def?.type === "transform" &&
      def.out
    ) {
      return walkType(def.out, path, hint, shared);
    }

    if (def.type === "pipe" || def.type === "transform" || !SUPPORTED_DEF_TYPE_SET.has(def.type)) {
      return { kind: "jsonValue" };
    }

    switch (def.type) {
      case "string": {
        const trim = hasTrimOverwriteCheck(def);
        return trim ? { kind: "string", trim: true } : { kind: "string" };
      }

      case "number":
        return { kind: "number", isInt: isIntegerNumberDef(def) };

      case "boolean":
        return { kind: "boolean" };

      case "unknown":
        return { kind: "jsonValue" };

      case "lazy": {
        if (isZodJsonLazy(schema)) {
          return { kind: "jsonValue" };
        }
        if (typeof def.getter !== "function") {
          findings.push({
            path,
            schemaName: schemaLabel(schema, "(anon)"),
            kind: "unknown_def",
            defType: "lazy",
            detail: "z.lazy() missing getter function"
          });
          return { kind: "jsonValue" };
        }

        let inner = lazyInnerCache.get(schema);
        if (!inner) {
          inner = def.getter();
          if (!isZodSchema(inner)) {
            findings.push({
              path,
              schemaName: schemaLabel(schema, "(anon)"),
              kind: "unknown_def",
              defType: "lazy",
              detail: "z.lazy() getter did not return a Zod schema"
            });
            return { kind: "jsonValue" };
          }
          lazyInnerCache.set(schema, inner);
        }

        if (activeLazy.has(schema)) {
          const existingStruct = structBySchema.get(inner);
          if (existingStruct) {
            return { kind: "struct", name: existingStruct };
          }
          return { kind: "jsonValue" };
        }

        activeLazy.add(schema);
        try {
          const lazyHint = namedSchemas.get(schema) ?? hint;
          return walkType(inner, path, lazyHint, shared);
        } finally {
          activeLazy.delete(schema);
        }
      }

      case "literal": {
        const val = Array.isArray(def.values) ? def.values[0] : undefined;
        if (typeof val === "string") return { kind: "string", literal: val };
        if (typeof val === "number") {
          return { kind: "number", isInt: Number.isInteger(val), literal: val };
        }
        if (typeof val === "boolean") return { kind: "boolean", literal: val };
        return { kind: "jsonValue" };
      }

      case "enum": {
        const existing = enumBySchema.get(schema);
        if (existing) return { kind: "enum", name: existing.name };
        const rawValues = def.entries ? Object.values(def.entries) : [];
        const stringValues = rawValues.filter((v): v is string => typeof v === "string");
        const name = allocateName(namedSchemas.get(schema) ?? hint);
        const decl: EnumDecl = { name, entries: buildEnumEntries(stringValues) };
        enumBySchema.set(schema, decl);
        enums.push(decl);
        return { kind: "enum", name };
      }

      case "record": {
        if (def.keyType) inspectNodeGate(def.keyType, `${path}.<key>`);
        const walkedValue = def.valueType
          ? walkType(def.valueType, `${path}.<value>`, `${hint}Value`, false)
          : ({ kind: "jsonValue" } as const);
        if (typedRecords && isStringLikeKey(def.keyType)) {
          return { kind: "map", value: walkedValue };
        }
        return { kind: "jsonValue" };
      }

      case "array": {
        const elem = def.element
          ? walkType(def.element, `${path}[]`, `${hint}Item`, false)
          : ({ kind: "jsonValue" } as const);
        return { kind: "array", element: elem, shared };
      }

      case "tuple": {
        const items = (def.items ?? []).map((item, idx) =>
          walkType(item, `${path}[${idx}]`, `${hint}Item${idx}`, false)
        );
        if (def.rest) walkType(def.rest, `${path}[...rest]`, `${hint}Rest`, false);
        return { kind: "tuple", items };
      }

      case "nullable": {
        const inner = def.innerType
          ? walkType(def.innerType, path, hint, shared)
          : ({ kind: "jsonValue" } as const);
        return { kind: "nullable", inner };
      }

      case "optional":
      case "default": {
        return def.innerType
          ? walkType(def.innerType, path, hint, shared)
          : { kind: "jsonValue" };
      }

      case "object": {
        const existing = structBySchema.get(schema);
        if (existing) return { kind: "struct", name: existing };

        const name = allocateName(namedSchemas.get(schema) ?? hint);
        structBySchema.set(schema, name);
        activeStructNames.add(name);

        const shape = def.shape ?? {};
        const fields: FieldDecl[] = [];
        let nonOptionalCount = 0;

        for (const [jsonKey, rawFieldSchema] of Object.entries(shape)) {
          const fieldPath = `${path}.${jsonKey}`;
          let cursor: ZodSchemaLike = rawFieldSchema;
          let optional = false;
          let nullable = false;
          let defaultValue: unknown = undefined;
          let hasDefault = false;

          while (true) {
            inspectNodeGate(cursor, fieldPath);
            const cdef = cursor._zod.def;
            if (cdef.type === "optional" && cdef.innerType) {
              optional = true;
              cursor = cdef.innerType;
            } else if (cdef.type === "nullable" && cdef.innerType) {
              nullable = true;
              cursor = cdef.innerType;
            } else if (cdef.type === "default" && cdef.innerType) {
              hasDefault = true;
              defaultValue = cdef.defaultValue;
              cursor = cdef.innerType;
            } else if (
              unwrapPreprocess &&
              !getCppMeta(cursor) &&
              cdef.type === "pipe" &&
              cdef.in?._zod?.def?.type === "transform" &&
              cdef.out
            ) {
              cursor = cdef.out;
            } else {
              break;
            }
          }

          const constraints = extractConstraints(cursor._zod.def);
          const isSharedCollection =
            cursor._zod.def.type === "array" && sharedFields.has(jsonKey);

          let typeNode = walkType(
            cursor,
            fieldPath,
            `${name}${toPascalCase(jsonKey)}`,
            isSharedCollection
          );

          if (typeNode.kind === "struct" && activeStructNames.has(typeNode.name)) {
            typeNode = { kind: "indirect", name: typeNode.name };
          }

          const nonOptionalBitIndex = optional ? undefined : nonOptionalCount++;

          fields.push({
            jsonKey,
            cppName: toCppIdentifier(jsonKey),
            optional,
            nullable,
            sharedCollection: isSharedCollection,
            nonOptionalBitIndex,
            hasDefault,
            defaultValue,
            constraints,
            typeNode
          });
        }

        const catchallType = def.catchall?._zod?.def?.type;
        const isStrict = catchallType === "never";
        const isPassthrough = Boolean(def.catchall) && !isStrict;
        if (def.catchall && !isStrict) {
          walkType(def.catchall, `${path}.<catchall>`, `${name}Extra`, false);
        }

        activeStructNames.delete(name);

        const decl: StructDecl = {
          name,
          fields,
          nonOptionalCount,
          isPassthrough,
          isStrict,
          customMeta: meta
        };
        structs.push(decl);
        decls.push({ kind: "struct", decl });
        return { kind: "struct", name };
      }

      case "union": {
        const existing = variantBySchema.get(schema);
        if (existing) return { kind: "variant", name: existing };

        const rawOptions = def.options ?? [];
        const hasNullOption = rawOptions.some((opt) => opt._zod.def.type === "null");
        const nonNullOptions = hasNullOption
          ? rawOptions.filter((opt) => opt._zod.def.type !== "null")
          : rawOptions;

        if (hasNullOption && nonNullOptions.length === 1) {
          return {
            kind: "nullable",
            inner: walkType(nonNullOptions[0]!, `${path}|0`, hint, false)
          };
        }

        const name = allocateName(namedSchemas.get(schema) ?? hint);
        variantBySchema.set(schema, name);

        const discriminator = def.discriminator;
        const options = nonNullOptions.map((opt, idx) => {
          const optHint = inferOptionHint(opt, name, discriminator, idx);
          const typeNode = walkType(opt, `${path}|${idx}`, optHint, false);
          const discVal = extractDiscriminatorValue(opt, discriminator);
          return { discriminatorValue: discVal, typeNode };
        });

        const decl: VariantDecl = { name, discriminator, options };
        variants.push(decl);
        decls.push({ kind: "variant", decl });
        const variantNode: TypeIR = { kind: "variant", name };
        return hasNullOption ? { kind: "nullable", inner: variantNode } : variantNode;
      }

      default:
        return { kind: "jsonValue" };
    }
  }

  for (const root of roots) {
    if (!isZodSchema(root.schema)) {
      throw new Error(`Root "${root.name}" is not a Zod v4 schema.`);
    }
    walkType(root.schema, root.name, root.name, false);
  }

  return { enums, structs, variants, decls, findings, skippedRefinements };
}
