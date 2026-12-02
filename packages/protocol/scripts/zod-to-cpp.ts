/**
 * Shared Zod v4 -> C++20/Qt6 schema generator (`fromJson`/`toJson` + `QJsonObject extras`
 * + `immer` persistent containers).
 *
 * Walks Zod v4's `schema._zod.def` graph directly (no JSON Schema intermediate step).
 *
 * Policy:
 * - `.refine` / `.superRefine` (validation-only): recorded in a header comment block
 *   and JSON manifest (`skipped-refinements.json`); server remains validator.
 * - `.trim()` (`overwrite` on string): accepted without failing the strict gate,
 *   but NOT applied during `fromJson` (decoding preserves exact wire values so
 *   load+save round-trips never alter the document). Edit paths may call
 *   `<ns>::normalizeTrimmed(...)` on fields annotated with `// zod: .trim()`.
 * - `z.json()` (`lazy`): mapped to `QJsonValue`; general recursive `z.lazy()` is supported.
 * - Strict gate: fails on `.transform`, `.preprocess`, non-trim `overwrite`, or
 *   any unknown Zod def/check kind unless annotated with `.meta({ cpp: { ... } })`.
 * - Split structs (D26): a struct named in `inlineFields` keeps the listed fields
 *   inline and moves every other field into a shared `<Name>Cold` part.
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

// ── Supported Zod v4 def/check surfaces (pinned by unit tests) ───────────────

export const SUPPORTED_DEF_TYPES = [
  "object",
  "array",
  "optional",
  "nullable",
  "default",
  "readonly",
  "null",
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

/** Strings with schema max_length >= this threshold are stored in `Box<QString>` (D15). */
export const BLOB_STRING_MIN_MAX_LENGTH = 65_536;

export interface CppMetaAnnotation {
  /** Hand-written C++ validator/parser function name in `<ns>::custom`. */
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
  client?: string;
}

export interface ContainerBitsSpec {
  branch: number;
  leaf?: number;
}

export interface RootDocumentAlias {
  structName: string;
  documentAlias?: string;
  rootAlias?: string;
}

export interface CodegenConfig {
  /** C++ namespace for generated symbols (e.g. `nt::schema` or `nodetool::node_editor::schema`). */
  namespace?: string;
  /** Generated header filename included by `.cpp` and getter check header. */
  headerFileName?: string;
  /** Generated source filename (used by `syncGeneratedArtifacts`). */
  sourceFileName?: string;
  /** Generated test getter-check header filename. */
  getterCheckFileName?: string;
  /** Source of truth comment text. */
  sourceOfTruth?: string;
  /** Root npm script name printed in banners and drift errors. */
  regenerateCommand?: string;
  /** Split structs (D26): inline field keys per struct name. */
  inlineFields?: Readonly<Record<string, readonly string[]>>;
  /** Container branching overrides (D27). */
  containerBits?: Readonly<Record<string, ContainerBitsSpec>>;
  /** Root-level array keys that use `Rows<T>`. */
  rootRowsFields?: ReadonlySet<string>;
  /** Per-struct array keys that use `Rows<T>` even on nested structs. */
  rowsFields?: Readonly<Record<string, readonly string[]>>;
  /** Struct names that receive a generated `applyPatch(T&, const QJsonObject&)`. */
  patchableStructs?: ReadonlySet<string>;
  /** Emit `Map<V>` (`std::map<QString, V>`) for typed `z.record(z.string(), V)`. */
  typedRecords?: boolean;
  /** Optional `using Document = ...` / `using Root = std::shared_ptr<const Document>` aliases. */
  rootDocumentAlias?: RootDocumentAlias;
}

export interface WalkOptions {
  /** Named schemas for stable C++ struct naming (e.g. module exports). */
  namedSchemas?: ReadonlyMap<unknown, string>;
  /** Client rule or `server-only: <reason>` per `${path}#${index}` (D16). */
  refinementClients?: Readonly<Record<string, string>>;
  /** Optional codegen configuration affecting walker decisions (split structs, rows, typed records). */
  config?: CodegenConfig;
}

export interface GeneratedCppFiles {
  header: string;
  source: string;
  skippedRefinementsJson: string;
  getterCheck: string;
}

// ── Internal IR ──────────────────────────────────────────────────────────────

interface EnumEntry {
  cppName: string;
  jsonValue: string;
}

interface EnumDecl {
  name: string;
  entries: EnumEntry[];
}

interface FieldDecl {
  jsonKey: string;
  cppName: string;
  cppType: string;
  optional: boolean;
  nullable: boolean;
  boxedSubObject: boolean;
  nonOptionalBitIndex?: number;
  defaultExpr?: string;
  typeNode: TypeIR;
  /** The field is in the struct's shared `<Name>Cold` part (D26). */
  cold: boolean;
}

interface StructDecl {
  name: string;
  fields: FieldDecl[];
  /** `<Name>Cold` when the struct is split (D26). */
  coldName?: string;
  nonOptionalCount: number;
  isPassthrough: boolean;
  customMeta?: CppMetaAnnotation;
}

interface VariantDecl {
  name: string;
  discriminator?: string;
  options: Array<{
    discriminatorValue?: string | number | boolean;
    typeNode: TypeIR;
  }>;
}

type TypeDecl =
  | { kind: "struct"; decl: StructDecl }
  | { kind: "variant"; decl: VariantDecl };

type ArrayContainer = "rows" | "list" | "vector";

type TypeIR =
  | { kind: "string"; literal?: string; trim?: boolean; boxed?: boolean }
  | { kind: "number"; isInt: boolean; literal?: number }
  | { kind: "boolean"; literal?: boolean }
  | { kind: "null" }
  | { kind: "enum"; name: string }
  | { kind: "struct"; name: string }
  | { kind: "indirect"; name: string }
  | { kind: "variant"; name: string }
  | { kind: "array"; element: TypeIR; container: ArrayContainer }
  | { kind: "map"; value: TypeIR }
  | { kind: "tuple"; items: TypeIR[] }
  | { kind: "jsonValue" }
  | { kind: "nullable"; inner: TypeIR }
  | { kind: "custom"; cppType: string; meta: CppMetaAnnotation };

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

interface ZodCheckDefLike {
  check?: string;
  type?: string;
  format?: string;
  maximum?: number;
  fn?: unknown;
  tx?: unknown;
}

interface ZodSchemaLike {
  _zod: { def: ZodDefLike };
  meta?: () => Record<string, unknown> | undefined;
}

export interface WalkResult {
  enums: EnumDecl[];
  structs: StructDecl[];
  variants: VariantDecl[];
  decls: TypeDecl[];
  findings: UnsupportedNodeFinding[];
  skippedRefinements: SkippedRefinement[];
}

// ── Helpers ──────────────────────────────────────────────────────────────────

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
  "Field",
  "has",
  "setOmitted",
  "fromJson",
  "toJson",
  "cold_",
  "cold",
  "editCold"
]);

const RESERVED_COLD_GETTER_NAMES = new Set(["cold", "editCold", "empty", "get", "edit"]);

function memberRead(f: FieldDecl): string {
  return f.cold ? `cold_.get().${f.cppName}` : f.cppName;
}

function memberAssign(obj: string, f: FieldDecl, rhs: string): string {
  return f.cold
    ? `${obj}.cold_.edit([&](auto& cold) { cold.${f.cppName} = ${rhs}; });`
    : `${obj}.${f.cppName} = ${rhs};`;
}

function publicRead(obj: string, f: FieldDecl): string {
  return f.cold ? `${obj}.${f.cppName}()` : `${obj}.${f.cppName}`;
}

export function isZodSchema(value: unknown): value is ZodSchemaLike {
  return (
    typeof value === "object" &&
    value !== null &&
    "_zod" in value &&
    typeof (value as { _zod?: { def?: unknown } })._zod?.def === "object" &&
    (value as { _zod?: { def?: unknown } })._zod?.def !== null
  );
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

export function toPascalCase(input: string): string {
  return input
    .replace(/[^a-zA-Z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("");
}

function fieldEnumOf(f: { jsonKey: string }): string {
  return `Field::${toPascalCase(f.jsonKey)}`;
}

function toCppIdentifier(name: string): string {
  const cleaned = name.replace(/[^a-zA-Z0-9_]/g, "_");
  const prefixed = /^[0-9]/.test(cleaned) ? `_${cleaned}` : cleaned;
  if (CPP_KEYWORDS.has(prefixed) || RESERVED_MEMBER_NAMES.has(prefixed)) {
    return `${prefixed}_`;
  }
  return prefixed;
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

function cppStringLiteral(value: string): string {
  return JSON.stringify(value);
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

function isBlobStringDef(def: ZodDefLike): boolean {
  if (def.type !== "string" || !Array.isArray(def.checks)) return false;
  return def.checks.some(
    (c) =>
      c?._zod?.def?.check === "max_length" &&
      typeof c._zod.def.maximum === "number" &&
      c._zod.def.maximum >= BLOB_STRING_MIN_MAX_LENGTH
  );
}

function isPersistentArrayElement(t: TypeIR): boolean {
  if (t.kind === "struct" || t.kind === "variant" || t.kind === "indirect") return true;
  if (t.kind === "nullable") return isPersistentArrayElement(t.inner);
  return false;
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

/** Build a stable schema -> PascalCase C++ name map from one or more TS modules. */
export function buildNameMapFromModules(
  modules: ReadonlyArray<Record<string, unknown>>,
  stripSchemaSuffix = false
): Map<unknown, string> {
  const map = new Map<unknown, string>();
  for (const mod of modules) {
    for (const key of Object.keys(mod).sort()) {
      const value = mod[key];
      if (isZodSchema(value) && !map.has(value)) {
        const cleanKey = stripSchemaSuffix && key.endsWith("Schema") && key.length > 6
          ? key.slice(0, -6)
          : key;
        map.set(value, toPascalCase(cleanKey));
      }
    }
  }
  return map;
}

// ── Schema Walker (direct `_zod.def` traversal) ──────────────────────────────

export function walkZodSchema(
  roots: Array<{ name: string; schema: unknown }>,
  options: WalkOptions = {}
): WalkResult {
  const namedSchemas = options.namedSchemas ?? new Map<unknown, string>();
  const refinementClients = options.refinementClients;
  const config = options.config ?? {};
  const inlineFieldsMap = config.inlineFields ?? {};
  const rootRowsFields = config.rootRowsFields ?? new Set<string>();
  const rowsFieldsMap = config.rowsFields ?? {};
  const typedRecords = Boolean(config.typedRecords);
  const rootNames = new Set(roots.map((r) => r.name));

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
          const key = `${path}#${customCheckOrdinal}`;
          const client = refinementClients?.[key];
          skippedRefinements.push({
            path,
            schemaName: label,
            defType: def.type,
            kind: cdef.fn ? "refine" : "superRefine",
            index: customCheckOrdinal,
            ...(client !== undefined ? { client } : {})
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

  function indirectIfActive(t: TypeIR): TypeIR {
    if (t.kind === "struct" && activeStructNames.has(t.name)) {
      return { kind: "indirect", name: t.name };
    }
    if (t.kind === "nullable") {
      return { kind: "nullable", inner: indirectIfActive(t.inner) };
    }
    return t;
  }

  function walkType(schema: ZodSchemaLike, path: string, hint: string, forceRows: boolean): TypeIR {
    const meta = inspectNodeGate(schema, path);
    const def = schema._zod.def;

    if (
      meta &&
      (def.type === "pipe" || def.type === "transform" || !SUPPORTED_DEF_TYPE_SET.has(def.type))
    ) {
      return {
        kind: "custom",
        cppType: meta.type ?? "QJsonValue",
        meta
      };
    }

    if (def.type === "pipe" || def.type === "transform" || !SUPPORTED_DEF_TYPE_SET.has(def.type)) {
      return { kind: "jsonValue" };
    }

    switch (def.type) {
      case "string": {
        const trim = hasTrimOverwriteCheck(def);
        const boxed = isBlobStringDef(def);
        return {
          kind: "string",
          ...(trim ? { trim: true } : {}),
          ...(boxed ? { boxed: true } : {})
        };
      }

      case "number":
        return { kind: "number", isInt: isIntegerNumberDef(def) };

      case "boolean":
        return { kind: "boolean" };

      case "null":
        return { kind: "null" };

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
          return walkType(inner, path, lazyHint, forceRows);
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
        const valType = def.valueType
          ? walkType(def.valueType, `${path}.<value>`, `${hint}Value`, false)
          : ({ kind: "jsonValue" } as const);
        if (
          typedRecords &&
          def.keyType?._zod?.def?.type === "string" &&
          valType.kind !== "jsonValue" &&
          valType.kind !== "custom"
        ) {
          return { kind: "map", value: indirectIfActive(valType) };
        }
        return { kind: "jsonValue" };
      }

      case "array": {
        const rawElem = def.element
          ? walkType(def.element, `${path}[]`, `${hint}Item`, false)
          : ({ kind: "jsonValue" } as const);
        const elem = indirectIfActive(rawElem);
        const container: ArrayContainer = forceRows
          ? "rows"
          : isPersistentArrayElement(elem)
            ? "list"
            : "vector";
        return { kind: "array", element: elem, container };
      }

      case "tuple": {
        const items = (def.items ?? []).map((item, idx) =>
          indirectIfActive(walkType(item, `${path}[${idx}]`, `${hint}Item${idx}`, false))
        );
        if (def.rest) walkType(def.rest, `${path}[...rest]`, `${hint}Rest`, false);
        return { kind: "tuple", items };
      }

      case "nullable": {
        const inner = def.innerType
          ? walkType(def.innerType, path, hint, forceRows)
          : ({ kind: "jsonValue" } as const);
        return { kind: "nullable", inner };
      }

      case "optional":
      case "default":
      case "readonly": {
        return def.innerType
          ? walkType(def.innerType, path, hint, forceRows)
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
          let staticDefault: unknown = undefined;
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
              staticDefault = cdef.defaultValue;
              cursor = cdef.innerType;
            } else if (cdef.type === "readonly" && cdef.innerType) {
              cursor = cdef.innerType;
            } else {
              break;
            }
          }

          const isRowsField =
            cursor._zod.def.type === "array" &&
            ((rootNames.has(name) && rootRowsFields.has(jsonKey)) ||
              Boolean(rowsFieldsMap[name]?.includes(jsonKey)));

          let typeNode = walkType(
            cursor,
            fieldPath,
            `${name}${toPascalCase(jsonKey)}`,
            isRowsField
          );

          if (typeNode.kind === "struct" && activeStructNames.has(typeNode.name)) {
            typeNode = { kind: "indirect", name: typeNode.name };
          }

          const rawBaseCpp = cppTypeOf(typeNode);
          const boxedSubObject =
            (optional || nullable) &&
            (typeNode.kind === "struct" || typeNode.kind === "variant");
          const baseCpp = boxedSubObject ? `Box<${rawBaseCpp}>` : rawBaseCpp;
          let fieldCppType = baseCpp;
          if (nullable && optional) {
            fieldCppType = `std::optional<Nullable<${baseCpp}>>`;
          } else if (optional || nullable) {
            fieldCppType = `std::optional<${baseCpp}>`;
          }

          const defaultExpr = hasDefault
            ? formatDefaultExpr(staticDefault, typeNode, optional, nullable, boxedSubObject, enums)
            : undefined;

          const nonOptionalBitIndex = optional ? undefined : nonOptionalCount++;

          fields.push({
            jsonKey,
            cppName: toCppIdentifier(jsonKey),
            cppType: fieldCppType,
            optional,
            nullable,
            boxedSubObject,
            nonOptionalBitIndex,
            defaultExpr,
            typeNode,
            cold: false
          });
        }

        const inlineKeys = inlineFieldsMap[name];
        if (inlineKeys) {
          const known = new Set(fields.map((f) => f.jsonKey));
          const unknown = inlineKeys.filter((k) => !known.has(k));
          if (unknown.length > 0) {
            throw new Error(`inlineFields.${name} names fields that the schema does not have: ${unknown.join(", ")}`);
          }
          for (const f of fields) {
            f.cold = !inlineKeys.includes(f.jsonKey);
            if (f.cold && RESERVED_COLD_GETTER_NAMES.has(f.cppName)) {
              throw new Error(`${name}.${f.cppName}: the getter of a cold field would hide a generated member`);
            }
          }
        }

        if (def.catchall) {
          walkType(def.catchall, `${path}.<catchall>`, `${name}Extra`, false);
        }

        activeStructNames.delete(name);

        const decl: StructDecl = {
          name,
          fields,
          coldName: inlineKeys && fields.some((f) => f.cold) ? `${name}Cold` : undefined,
          nonOptionalCount,
          isPassthrough: Boolean(def.catchall),
          customMeta: meta
        };
        structs.push(decl);
        decls.push({ kind: "struct", decl });
        return { kind: "struct", name };
      }

      case "union": {
        const existing = variantBySchema.get(schema);
        if (existing) return { kind: "variant", name: existing };

        const name = allocateName(namedSchemas.get(schema) ?? hint);
        variantBySchema.set(schema, name);

        const discriminator = def.discriminator;
        const options = (def.options ?? []).map((opt, idx) => {
          const optHint = inferOptionHint(opt, name, discriminator, idx);
          const typeNode = indirectIfActive(walkType(opt, `${path}|${idx}`, optHint, false));
          const discVal = extractDiscriminatorValue(opt, discriminator);
          return { discriminatorValue: discVal, typeNode };
        });

        const decl: VariantDecl = { name, discriminator, options };
        variants.push(decl);
        decls.push({ kind: "variant", decl });
        return { kind: "variant", name };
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

function extractDiscriminatorValue(
  option: ZodSchemaLike,
  discriminator: string | undefined
): string | number | boolean | undefined {
  if (!discriminator) return undefined;
  const def = option._zod.def;
  if (def.type !== "object" || !def.shape) return undefined;
  const field = def.shape[discriminator];
  if (!field || field._zod.def.type !== "literal") return undefined;
  const val = field._zod.def.values?.[0];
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

function cppTypeOf(t: TypeIR): string {
  switch (t.kind) {
    case "string":
      return t.boxed ? "Box<QString>" : "QString";
    case "number":
      return t.isInt ? "int64_t" : "double";
    case "boolean":
      return "bool";
    case "null":
      return "std::nullptr_t";
    case "enum":
    case "struct":
    case "variant":
      return t.name;
    case "indirect":
      return `Indirect<${t.name}>`;
    case "array": {
      const elem = cppTypeOf(t.element);
      if (t.container === "rows") return `Rows<${elem}>`;
      if (t.container === "list") return `List<${elem}>`;
      return `std::vector<${elem}>`;
    }
    case "map":
      return `Map<${cppTypeOf(t.value)}>`;
    case "tuple": {
      if (
        t.items.length > 0 &&
        t.items.every((item) => cppTypeOf(item) === cppTypeOf(t.items[0]))
      ) {
        return `std::array<${cppTypeOf(t.items[0])}, ${t.items.length}>`;
      }
      return `std::tuple<${t.items.map(cppTypeOf).join(", ")}>`;
    }
    case "jsonValue":
      return "QJsonValue";
    case "nullable":
      return `std::optional<${cppTypeOf(t.inner)}>`;
    case "custom":
      return t.cppType;
  }
}

function formatDefaultExpr(
  value: unknown,
  typeNode: TypeIR,
  optional: boolean,
  nullable: boolean,
  boxedSubObject: boolean,
  enums: EnumDecl[]
): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "function") return undefined;

  const baseCpp = boxedSubObject ? `Box<${cppTypeOf(typeNode)}>` : cppTypeOf(typeNode);

  if (value === null && nullable) {
    return optional ? `Nullable<${baseCpp}>{std::nullopt}` : "std::nullopt";
  }

  let expr: string | undefined;
  if (typeNode.kind === "string" && typeof value === "string") {
    const lit = `QStringLiteral(${cppStringLiteral(value)})`;
    expr = typeNode.boxed ? `Box<QString>(${lit})` : lit;
  } else if (typeNode.kind === "number" && typeof value === "number") {
    expr = typeNode.isInt ? `${Math.trunc(value)}` : formatDouble(value);
  } else if (typeNode.kind === "boolean" && typeof value === "boolean") {
    expr = value ? "true" : "false";
  } else if (typeNode.kind === "enum" && typeof value === "string") {
    const decl = enums.find((e) => e.name === typeNode.name);
    const entry = decl?.entries.find((en) => en.jsonValue === value);
    if (entry) {
      expr = `${typeNode.name}::${entry.cppName}`;
    }
  } else if (typeNode.kind === "array" && Array.isArray(value) && value.length === 0) {
    expr = "{}";
  } else if (typeNode.kind === "map" && typeof value === "object" && value !== null && Object.keys(value).length === 0) {
    expr = "{}";
  }

  if (expr === undefined) return undefined;
  if (nullable && optional) return `Nullable<${baseCpp}>{${expr}}`;
  return expr;
}

function formatDouble(value: number): string {
  const s = String(value);
  return s.includes(".") || s.includes("e") || s.includes("E") ? s : `${s}.0`;
}

// ── C++ Code Emitter ─────────────────────────────────────────────────────────

export function emitCpp(walk: WalkResult, config: CodegenConfig = {}): GeneratedCppFiles {
  const ns = config.namespace ?? "nt::schema";
  const headerFileName = config.headerFileName ?? "Schema.h";
  const sourceOfTruth = config.sourceOfTruth ?? "packages/protocol";
  const regenerateCommand = config.regenerateCommand ?? "generate:schema-cpp";
  const containerBits = config.containerBits ?? {};
  const patchableStructs = config.patchableStructs ?? new Set<string>();
  const rootAlias = config.rootDocumentAlias;

  const h: string[] = [];
  const cpp: string[] = [];
  const structByName = new Map<string, StructDecl>(walk.structs.map((s) => [s.name, s]));

  const banner = [
    "// GENERATED FILE — DO NOT EDIT.",
    `// Source of truth: ${sourceOfTruth}`,
    `// Regenerate with the root package script ${regenerateCommand}.`,
    ""
  ];

  h.push(...banner);
  h.push(
    `// Skipped refinements (validation-only; server remains validator): ${walk.skippedRefinements.length}`
  );
  for (const [idx, ref] of walk.skippedRefinements.entries()) {
    h.push(
      `//   ${idx + 1}. ${ref.path} (${ref.schemaName}, def=${ref.defType}): ${ref.kind}#${ref.index}`
    );
  }
  h.push("");

  h.push("#pragma once", "");
  h.push(
    "#include <QJsonArray>",
    "#include <QJsonObject>",
    "#include <QJsonValue>",
    "#include <QString>",
    "",
    "#include <immer/box.hpp>",
    "#include <immer/flex_vector.hpp>",
    "#include <immer/heap/cpp_heap.hpp>",
    "#include <immer/heap/heap_policy.hpp>",
    "#include <immer/memory_policy.hpp>",
    "#include <immer/refcount/refcount_policy.hpp>",
    "",
    "#include <array>",
    "#include <bitset>",
    "#include <cstddef>",
    "#include <cstdint>",
    "#include <map>",
    "#include <memory>",
    "#include <optional>",
    "#include <tuple>",
    "#include <type_traits>",
    "#include <utility>",
    "#include <variant>",
    "#include <vector>",
    "",
    `namespace ${ns} {`,
    "",
    "// Distinguishes an omitted optional key from an explicit JSON null.",
    "template <typename T>",
    "struct Nullable {",
    "    std::optional<T> value;",
    "    bool operator==(const Nullable&) const = default;",
    "};",
    "",
    "// Value-comparing shared indirection for recursive schema structs.",
    "template <typename T>",
    "class Indirect {",
    "public:",
    "    Indirect() = default;",
    "    explicit Indirect(std::shared_ptr<const T> ptr) : ptr_(std::move(ptr)) {}",
    "    explicit Indirect(T value) : ptr_(std::make_shared<const T>(std::move(value))) {}",
    "    explicit operator bool() const noexcept { return static_cast<bool>(ptr_); }",
    "    const T& operator*() const { return *ptr_; }",
    "    const T* operator->() const noexcept { return ptr_.get(); }",
    "    const T* get() const noexcept { return ptr_.get(); }",
    "    bool operator==(const Indirect& other) const {",
    "        if (ptr_ == other.ptr_) { return true; }",
    "        if (!ptr_ || !other.ptr_) { return false; }",
    "        return *ptr_ == *other.ptr_;",
    "    }",
    "",
    "private:",
    "    std::shared_ptr<const T> ptr_;",
    "};",
    "",
    "// Plain heap, atomic reference counts, no transience across threads.",
    "using Memory = immer::memory_policy<",
    "    immer::heap_policy<immer::cpp_heap>,",
    "    immer::refcount_policy,",
    "    immer::spinlock_policy>;",
    "",
    "template <typename T> using Box = immer::box<T, Memory>;",
    "",
    "// The immer B and BL bits of the containers of one element type (D27).",
    "template <typename T>",
    "struct ListBits {",
    "    static constexpr immer::detail::rbts::bits_t branch = immer::default_bits;",
    "    static constexpr immer::detail::rbts::bits_t leaf = immer::detail::rbts::derive_bits_leaf<T, Memory, branch>;",
    "};",
    "template <typename T> using List = immer::flex_vector<T, Memory, ListBits<T>::branch, ListBits<T>::leaf>;",
    "template <typename T> using Rows = List<Box<T>>;",
    "template <typename T> using Map = std::map<QString, T>;",
    "",
    "// The shared part of a split struct (D26): the fields that edits seldom write.",
    "// A copy of the owner shares the part with one reference count. The part is",
    "// absent while every field holds its default, so it allocates nothing then.",
    "// Thread-safe for reads like `Box<T>`. `edit()` writes in place only when this",
    "// owner holds the only reference, through the move overload of `Box::update`.",
    "template <typename T>",
    "class ColdPart {",
    "public:",
    "    const T& get() const { return box_.has_value() ? box_->get() : T::empty(); }",
    "    template <typename Fn>",
    "    void edit(Fn&& fn) {",
    "        if (!box_.has_value()) {",
    "            T value = T::empty();",
    "            fn(value);",
    "            box_ = Box<T>(std::move(value));",
    "            return;",
    "        }",
    "        box_ = std::move(*box_).update([&fn](T value) {",
    "            fn(value);",
    "            return value;",
    "        });",
    "    }",
    "    void assign(T value) { box_ = Box<T>(std::move(value)); }",
    "    bool operator==(const ColdPart& other) const { return &get() == &other.get() || get() == other.get(); }",
    "",
    "private:",
    "    std::optional<Box<T>> box_;",
    "};",
    "",
    "// Edit-time normalization helper for Zod `.trim()` string fields (marked `// zod: .trim()`).",
    "// `fromJson()` intentionally preserves exact wire values without normalization;",
    "// apply `normalizeTrimmed()` only when a value is edited.",
    "inline QString normalizeTrimmed(const QString& value) {",
    "    return value.trimmed();",
    "}",
    "",
    "// Removes a key from `extras` and rebuilds the object. QJsonObject::remove",
    "// keeps the removed value's bytes in the shared container, so a copy alone",
    "// would keep a large malformed value alive.",
    "inline void dropExtrasKey(QJsonObject& extras, const QString& key) {",
    "    if (!extras.contains(key)) { return; }",
    "    QJsonObject rebuilt;",
    "    for (auto it = extras.constBegin(); it != extras.constEnd(); ++it) {",
    "        if (it.key() != key) { rebuilt.insert(it.key(), it.value()); }",
    "    }",
    "    extras = std::move(rebuilt);",
    "}",
    ""
  );

  for (const s of walk.structs) {
    h.push(`struct ${s.name};`);
  }
  if (walk.structs.length > 0) h.push("");

  for (const [element, bits] of Object.entries(containerBits)) {
    const leaf = bits.leaf ?? `immer::detail::rbts::derive_bits_leaf<${element}, Memory, ${bits.branch}>`;
    h.push("template <>");
    h.push(`struct ListBits<${element}> {`);
    h.push(`    static constexpr immer::detail::rbts::bits_t branch = ${bits.branch};`);
    h.push(`    static constexpr immer::detail::rbts::bits_t leaf = ${leaf};`);
    h.push("};");
  }
  if (Object.keys(containerBits).length > 0) h.push("");

  for (const e of walk.enums) {
    h.push(`enum class ${e.name} {`);
    for (const entry of e.entries) {
      h.push(`    ${entry.cppName},`);
    }
    h.push("};");
    h.push(`QString toJsonString(${e.name} value);`);
    h.push(`std::optional<${e.name}> fromJsonString_${e.name}(const QString& value);`);
    h.push("");
  }

  for (const item of walk.decls) {
    if (item.kind === "struct") {
      emitStructHeader(h, item.decl, patchableStructs);
    } else {
      emitVariantHeader(h, item.decl);
    }
  }

  if (rootAlias && structByName.has(rootAlias.structName)) {
    const docAlias = rootAlias.documentAlias ?? "Document";
    h.push(`using ${docAlias} = ${rootAlias.structName};`);
    if (rootAlias.rootAlias) {
      h.push(
        "",
        "// Shared: UI, save workers, and undo history hold one immutable root.",
        `using ${rootAlias.rootAlias} = std::shared_ptr<const ${docAlias}>;`
      );
    }
    h.push("");
  }

  h.push(`}  // namespace ${ns}`, "");

  cpp.push(...banner);
  cpp.push(`#include "${headerFileName}"`, "");
  cpp.push(`namespace ${ns} {`, "");

  for (const e of walk.enums) {
    emitEnumSource(cpp, e);
  }
  for (const item of walk.decls) {
    if (item.kind === "struct") {
      emitStructSource(cpp, item.decl, patchableStructs);
    } else {
      emitVariantSource(cpp, item.decl, structByName);
    }
  }

  cpp.push(`}  // namespace ${ns}`, "");

  const skippedRefinementsJson =
    JSON.stringify(
      {
        source: sourceOfTruth,
        policy: "validation-only; server remains validator",
        count: walk.skippedRefinements.length,
        refinements: walk.skippedRefinements
      },
      null,
      2
    ) + "\n";

  return {
    header: h.join("\n"),
    source: cpp.join("\n"),
    skippedRefinementsJson,
    getterCheck: emitGetterCheck(walk.structs, walk.variants, ns, headerFileName)
  };
}

function typeHasTrim(t: TypeIR): boolean {
  if (t.kind === "string") return Boolean(t.trim);
  if (t.kind === "array") return typeHasTrim(t.element);
  if (t.kind === "map") return typeHasTrim(t.value);
  if (t.kind === "nullable") return typeHasTrim(t.inner);
  return false;
}

// ── Typed getters: `<name>Or(fallback)` ──────────────────────────────────────

interface ScalarGetter {
  name: string;
  key: string;
  cppType: string;
  decl: string;
  fallbackA: string;
  fallbackB: string;
  expected: (fb: string) => string;
}

function scalarGetterOf(f: FieldDecl): ScalarGetter | undefined {
  const t = f.typeNode;
  const key = `QLatin1StringView(${cppStringLiteral(f.jsonKey)})`;
  let retType: string;
  let present: (x: string) => string;
  let convert: (fb: string) => string;
  let fbA: string;
  let fbB: string;
  let paramDefault: string;
  let expected: (fb: string) => string;
  switch (t.kind) {
    case "string":
      retType = "QString";
      present = (x) => (t.boxed ? `(${x}).get()` : x);
      convert = (fb) => `extras.value(${key}).toString(${fb})`;
      expected = (fb) => `src.value(${key}).toString(${fb})`;
      fbA = 'QStringLiteral("fb-a")';
      fbB = 'QStringLiteral("fb-b")';
      paramDefault = "{}";
      break;
    case "enum":
      retType = "QString";
      present = (x) => `toJsonString(${x})`;
      convert = (fb) => `extras.value(${key}).toString(${fb})`;
      expected = (fb) => `src.value(${key}).toString(${fb})`;
      fbA = 'QStringLiteral("fb-a")';
      fbB = 'QStringLiteral("fb-b")';
      paramDefault = "{}";
      break;
    case "boolean":
      retType = "bool";
      present = (x) => x;
      convert = (fb) => `extras.value(${key}).toBool(${fb})`;
      expected = (fb) => `src.value(${key}).toBool(${fb})`;
      fbA = "true";
      fbB = "false";
      paramDefault = "false";
      break;
    case "number": {
      const base = cppTypeOf(t);
      retType = base;
      present = (x) => x;
      if (t.isInt) {
        convert = (fb) => `static_cast<${base}>(extras.value(${key}).toInteger(${fb}))`;
        expected = (fb) => `static_cast<${base}>(src.value(${key}).toInteger(${fb}))`;
        fbA = `static_cast<${base}>(31337)`;
        fbB = `static_cast<${base}>(-9)`;
      } else {
        convert = (fb) => `extras.value(${key}).toDouble(${fb})`;
        expected = (fb) => `src.value(${key}).toDouble(${fb})`;
        fbA = "1234.5";
        fbB = "-7.25";
      }
      paramDefault = "0";
      break;
    }
    default:
      return undefined;
  }
  const fb = "fallback_";
  const ref = memberRead(f);
  let body: string;
  if (f.optional && f.nullable) {
    body = `${ref}.has_value() && ${ref}->value.has_value() ? ${retType}(${present(`*${ref}->value`)}) : ${convert(fb)}`;
  } else if (f.optional) {
    body = `${ref}.has_value() ? ${retType}(${present(`*${ref}`)}) : ${convert(fb)}`;
  } else if (f.nullable) {
    body = `has(${fieldEnumOf(f)}) && ${ref}.has_value() ? ${retType}(${present(`*${ref}`)}) : ${convert(fb)}`;
  } else {
    body = `has(${fieldEnumOf(f)}) ? ${retType}(${present(ref)}) : ${convert(fb)}`;
  }
  const param = retType === "QString" ? `const QString& ${fb} = ${paramDefault}` : `${retType} ${fb} = ${paramDefault}`;
  return {
    name: `${f.cppName}Or`,
    key,
    cppType: retType,
    decl: `    ${retType} ${f.cppName}Or(${param}) const { return ${body}; }`,
    fallbackA: fbA,
    fallbackB: fbB,
    expected
  };
}

function emitScalarGetters(s: StructDecl): string[] {
  const lines: string[] = [];
  const getters = s.fields.map(scalarGetterOf).filter((g): g is ScalarGetter => g !== undefined);
  if (getters.length > 0) {
    lines.push(
      "    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string)."
    );
  }
  for (const g of getters) {
    lines.push(g.decl);
  }
  return lines;
}

function emitTreeCheckStmt(valueExpr: string, srcExpr: string, t: TypeIR, depth: number): string | undefined {
  const fail = (call: string): string => `if (const QString e = ${call}; !e.isEmpty()) { return e; }`;
  switch (t.kind) {
    case "struct":
      return fail(`checkTree(${valueExpr}, ${srcExpr}.toObject())`);
    case "indirect":
      return `if (${valueExpr}) { ${fail(`checkTree(*${valueExpr}, ${srcExpr}.toObject())`)} }`;
    case "variant":
      return fail(`checkTree(${valueExpr}, ${srcExpr})`);
    case "nullable": {
      const inner = emitTreeCheckStmt(`(*${valueExpr})`, srcExpr, t.inner, depth);
      return inner === undefined ? undefined : `if ((${valueExpr}).has_value()) { ${inner} }`;
    }
    case "array": {
      const el = `el${depth}`;
      const arr = `a${depth}`;
      const idx = `i${depth}`;
      const inner = emitTreeCheckStmt(t.container === "rows" ? `${el}.get()` : el, `${arr}.at(${idx})`, t.element, depth + 1);
      if (inner === undefined) return undefined;
      return `{ const QJsonArray ${arr} = ${srcExpr}.toArray(); qsizetype ${idx} = 0; for (const auto& ${el} : ${valueExpr}) { ${inner} ++${idx}; } }`;
    }
    case "map": {
      const kv = `kv${depth}`;
      const obj = `o${depth}`;
      const inner = emitTreeCheckStmt(`${kv}.second`, `${obj}.value(${kv}.first)`, t.value, depth + 1);
      if (inner === undefined) return undefined;
      return `{ const QJsonObject ${obj} = ${srcExpr}.toObject(); for (const auto& ${kv} : ${valueExpr}) { ${inner} } }`;
    }
    default:
      return undefined;
  }
}

function emitGetterCheck(
  structs: StructDecl[],
  variants: VariantDecl[],
  ns: string,
  headerFileName: string
): string {
  const out: string[] = [
    "// GENERATED FILE — DO NOT EDIT. Tests only: every typed getter equals the old JSON read.",
    "#pragma once",
    "",
    `#include "${headerFileName}"`,
    "",
    `namespace ${ns} {`,
    ""
  ];
  for (const s of structs) {
    const getters = s.fields.map(scalarGetterOf).filter((g): g is ScalarGetter => g !== undefined);
    if (getters.length === 0) continue;
    out.push(`// Returns the name of the first getter of ${s.name} that differs from the read of \`src\`, or an empty string.`);
    out.push(`inline QString checkGetters(const ${s.name}& node, const QJsonObject& src) {`);
    for (const g of getters) {
      for (const fb of [g.fallbackA, g.fallbackB]) {
        out.push(`    if (!(node.${g.name}(${fb}) == ${g.expected(fb)})) { return QStringLiteral("${s.name}::${g.name}"); }`);
      }
    }
    out.push("    return {};", "}", "");
  }

  const withGetters = new Set(
    structs.filter((s) => s.fields.some((f) => scalarGetterOf(f) !== undefined)).map((s) => s.name)
  );
  out.push(
    "// Returns a failure when a source key is in both `extras` and the typed fields, in neither, or in `extras` with another value.",
    "template <typename T>",
    "QString checkExtras(const T& node, const QJsonObject& src, const QString& where) {",
    "    T typed = node;",
    "    typed.extras = {};",
    "    const QJsonObject written = typed.toJson();",
    "    for (auto it = src.constBegin(); it != src.constEnd(); ++it) {",
    "        const bool inExtras = node.extras.contains(it.key());",
    "        if (inExtras == written.contains(it.key())) { return where + QStringLiteral(\"::extras \") + it.key(); }",
    "        if (inExtras && node.extras.value(it.key()) != it.value()) { return where + QStringLiteral(\"::extras value \") + it.key(); }",
    "    }",
    "    for (auto it = node.extras.constBegin(); it != node.extras.constEnd(); ++it) {",
    "        if (!src.contains(it.key())) { return where + QStringLiteral(\"::extras extra key \") + it.key(); }",
    "    }",
    "    return {};",
    "}",
    ""
  );
  for (const s of structs) {
    out.push(`QString checkTree(const ${s.name}& node, const QJsonObject& src);`);
  }
  const seenVariants = new Set<string>();
  const uniqueVariants = variants.filter((v) => {
    const key = getUniqueVariantOptions(v).map((o) => o.cppType).join(",");
    if (seenVariants.has(key)) return false;
    seenVariants.add(key);
    return true;
  });
  for (const v of uniqueVariants) {
    out.push(`QString checkTree(const ${v.name}& node, const QJsonValue& src);`);
  }
  out.push("");
  for (const s of structs) {
    out.push(`// Checks ${s.name} and each struct inside it against \`src\`.`);
    out.push(`inline QString checkTree(const ${s.name}& node, const QJsonObject& src) {`);
    if (withGetters.has(s.name)) {
      out.push("    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }");
    }
    out.push(`    if (const QString e = checkExtras(node, src, QStringLiteral("${s.name}")); !e.isEmpty()) { return e; }`);
    for (const f of s.fields) {
      let cond: string;
      let valueExpr: string;
      const ref = publicRead("node", f);
      const box = (x: string): string => (f.boxedSubObject ? `${x}.get()` : x);
      if (f.optional && f.nullable) {
        cond = `${ref}.has_value() && ${ref}->value.has_value()`;
        valueExpr = f.boxedSubObject ? `${ref}->value->get()` : `(*${ref}->value)`;
      } else if (f.optional) {
        cond = `${ref}.has_value()`;
        valueExpr = f.boxedSubObject ? `${ref}->get()` : `(*${ref})`;
      } else if (f.nullable) {
        cond = `node.has(${ns}::${s.name}::${fieldEnumOf(f)}) && ${ref}.has_value()`;
        valueExpr = f.boxedSubObject ? `${ref}->get()` : `(*${ref})`;
      } else {
        cond = `node.has(${ns}::${s.name}::${fieldEnumOf(f)})`;
        valueExpr = box(ref);
      }
      const stmt = emitTreeCheckStmt(valueExpr, `src.value(QStringLiteral(${cppStringLiteral(f.jsonKey)}))`, f.typeNode, 0);
      if (stmt !== undefined) {
        out.push(`    if (${cond}) { ${stmt} }`);
      }
    }
    out.push("    return {};", "}", "");
  }
  for (const v of uniqueVariants) {
    out.push(`inline QString checkTree(const ${v.name}& node, const QJsonValue& src) {`);
    out.push("    return std::visit([&src](const auto& alt) -> QString {");
    out.push("        if constexpr (requires { checkTree(alt, src.toObject()); }) {");
    out.push("            return checkTree(alt, src.toObject());");
    out.push("        } else if constexpr (requires { checkTree(alt, src); }) {");
    out.push("            return checkTree(alt, src);");
    out.push("        } else {");
    out.push("            return {};");
    out.push("        }");
    out.push("    }, node);");
    out.push("}", "");
  }
  out.push(`}  // namespace ${ns}`, "");
  return out.join("\n");
}

function emitFieldDecl(out: string[], f: FieldDecl): void {
  const trimNote = typeHasTrim(f.typeNode) ? "  // zod: .trim()" : "";
  if (f.defaultExpr !== undefined) {
    out.push(`    ${f.cppType} ${f.cppName} = ${f.defaultExpr};${trimNote}`);
  } else {
    out.push(`    ${f.cppType} ${f.cppName}{};${trimNote}`);
  }
}

function emitColdStructHeader(out: string[], s: StructDecl, coldName: string): void {
  out.push(`// The fields of ${s.name} that edits seldom write (D26). ${s.name} holds them in`);
  out.push("// `cold_`, so a copy of it shares them.");
  out.push(`struct ${coldName} {`);
  for (const f of s.fields) {
    if (f.cold) emitFieldDecl(out, f);
  }
  out.push("");
  out.push(`    bool operator==(const ${coldName}&) const = default;`);
  out.push("    // The value with each field at its default. An absent part reads it.");
  out.push(`    static const ${coldName}& empty();`);
  out.push("};", "");
}

function emitStructHeader(
  out: string[],
  s: StructDecl,
  patchableStructs: ReadonlySet<string>
): void {
  if (s.coldName) {
    emitColdStructHeader(out, s, s.coldName);
  }
  out.push(`struct ${s.name} {`);
  for (const f of s.fields) {
    if (!f.cold) emitFieldDecl(out, f);
  }
  if (s.coldName) {
    out.push(`    ColdPart<${s.coldName}> cold_{};`);
  }
  out.push("    QJsonObject extras;");
  if (s.nonOptionalCount > 0) {
    out.push(`    std::bitset<${s.nonOptionalCount}> omittedFields_{};`);
    out.push("");
    out.push("    // One enumerator for each non-optional field: its bit in `omittedFields_`.");
    const enumerators = s.fields
      .filter((f) => f.nonOptionalBitIndex !== undefined)
      .map((f) => `${toPascalCase(f.jsonKey)} = ${f.nonOptionalBitIndex}`);
    const names = enumerators.map((e) => e.split(" ")[0]);
    if (new Set(names).size !== names.length) {
      throw new Error(`${s.name}: two non-optional fields map to the same Field enumerator (${names.join(", ")})`);
    }
    out.push(`    enum class Field : std::size_t { ${enumerators.join(", ")} };`);
    out.push("    // True when the input had the key or C++ code set the field, so `toJson` writes it.");
    out.push("    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }");
    out.push("    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }");
  }
  if (s.coldName) {
    out.push("");
    out.push("    // The fields in `cold_`. Write them with `editCold([&](auto& cold) { cold.<field> = value; })`,");
    out.push("    // which copies a shared part first.");
    out.push(`    const ${s.coldName}& cold() const { return cold_.get(); }`);
    out.push("    template <typename Fn>");
    out.push("    void editCold(Fn&& fn) { cold_.edit(std::forward<Fn>(fn)); }");
    for (const f of s.fields) {
      if (f.cold) out.push(`    const ${f.cppType}& ${f.cppName}() const { return cold_.get().${f.cppName}; }`);
    }
  }
  out.push("");
  out.push(`    bool operator==(const ${s.name}&) const = default;`);

  for (const f of s.fields) {
    const isBoxedString = f.typeNode.kind === "string" && Boolean(f.typeNode.boxed);
    if (f.nonOptionalBitIndex === undefined && !isBoxedString) {
      continue;
    }
    const setterName = `with${toPascalCase(f.jsonKey)}`;
    const cur = memberRead(f);
    const assign = (rhs: string): string => memberAssign("copy", f, rhs);
    const keyLiteral = `QStringLiteral(${cppStringLiteral(f.jsonKey)})`;
    const clearBit =
      (f.nonOptionalBitIndex !== undefined ? ` copy.setOmitted(${fieldEnumOf(f)}, false);` : "") +
      ` dropExtrasKey(copy.extras, ${keyLiteral});`;
    if (isBoxedString && !f.nullable && !f.optional) {
      out.push(
        `    ${s.name} ${setterName}(QString value) const { ${s.name} copy = *this; if (${cur}.get() != value) { ${assign("Box<QString>(std::move(value))")} }${clearBit} return copy; }`
      );
      out.push(
        `    ${s.name} ${setterName}(const Box<QString>& value) const { ${s.name} copy = *this; if (${cur}.get() != value.get()) { ${assign("value")} }${clearBit} return copy; }`
      );
    } else if (isBoxedString && f.nullable && !f.optional) {
      out.push(
        `    ${s.name} ${setterName}(std::optional<QString> value) const { ${s.name} copy = *this; if (!value.has_value()) { ${assign("std::nullopt")} } else if (!${cur}.has_value() || ${cur}->get() != *value) { ${assign("Box<QString>(std::move(*value))")} }${clearBit} return copy; }`
      );
      out.push(
        `    ${s.name} ${setterName}(const Box<QString>& value) const { ${s.name} copy = *this; if (!${cur}.has_value() || ${cur}->get() != value.get()) { ${assign("value")} }${clearBit} return copy; }`
      );
    } else {
      out.push(
        `    ${s.name} ${setterName}(${f.cppType} value) const { ${s.name} copy = *this; ${assign("std::move(value)")}${clearBit} return copy; }`
      );
    }
  }

  out.push("");
  out.push(`    static ${s.name} fromJson(const QJsonObject& obj);`);
  out.push("    QJsonObject toJson() const;");
  for (const line of emitScalarGetters(s)) {
    out.push(line);
  }
  out.push("};", "");
  if (patchableStructs.has(s.name)) {
    out.push(`// Writes each key of \`patch\` into its field with the rules of \`fromJson\`: a cold field through`);
    out.push("// `editCold`, the omitted bit kept current, an unknown key or a value of the wrong type in");
    out.push("// `extras`. JSON null removes the key (the web's `undefined`). The patch is the JSON boundary.");
    out.push(`void applyPatch(${s.name}& out, const QJsonObject& patch);`, "");
  }
}

function emitApplyPatchSource(out: string[], s: StructDecl): void {
  out.push(`void applyPatch(${s.name}& out, const QJsonObject& patch) {`);
  if (s.nonOptionalCount > 0) {
    out.push(`    using Field = ${s.name}::Field;`);
  }
  out.push(`    static const ${s.name} defaults_{};`);
  out.push("    for (auto it = patch.constBegin(); it != patch.constEnd(); ++it) {");
  out.push("        const QString& key = it.key();");
  out.push("        const QJsonValue& val = it.value();");
  out.push("        out.extras.remove(key);");
  s.fields.forEach((f, idx) => {
    const branch = idx === 0 ? "if" : "else if";
    out.push(`        ${branch} (key == QStringLiteral(${cppStringLiteral(f.jsonKey)})) {`);
    const reset =
      f.nonOptionalBitIndex !== undefined ? ` out.setOmitted(${fieldEnumOf(f)});` : "";
    if (f.cold) {
      out.push(`            out.editCold([&](${s.coldName}& cold) {`);
      out.push("                bool coldTouched = false;");
      out.push("                (void)coldTouched;");
      out.push(`                cold.${f.cppName} = ${s.coldName}::empty().${f.cppName};${reset}`);
      out.push("                if (val.isNull()) { return; }");
      const body: string[] = [];
      emitFieldParseBody(body, f);
      for (const line of body) out.push(`    ${line}`);
      out.push("            });");
    } else {
      out.push(`            out.${f.cppName} = defaults_.${f.cppName};${reset}`);
      out.push("            if (!val.isNull()) {");
      const body: string[] = [];
      emitFieldParseBody(body, f);
      for (const line of body) out.push(`    ${line}`);
      out.push("            }");
    }
    out.push("        }");
  });
  out.push(s.fields.length === 0 ? "        if (!val.isNull()) {" : "        else if (!val.isNull()) {");
  out.push("            out.extras.insert(key, val);");
  out.push("        }");
  out.push("    }");
  out.push("}", "");
}

function getUniqueVariantOptions(v: VariantDecl): Array<{ cppType: string; typeNode: TypeIR }> {
  const unique: Array<{ cppType: string; typeNode: TypeIR }> = [];
  const seen = new Set<string>();
  for (const opt of v.options) {
    const t = cppTypeOf(opt.typeNode);
    if (!seen.has(t)) {
      seen.add(t);
      unique.push({ cppType: t, typeNode: opt.typeNode });
    }
  }
  if (!seen.has("QJsonValue")) {
    unique.push({ cppType: "QJsonValue", typeNode: { kind: "jsonValue" } });
  }
  return unique;
}

function emitVariantHeader(out: string[], v: VariantDecl): void {
  const unique = getUniqueVariantOptions(v);
  out.push(`using ${v.name} = std::variant<${unique.map((u) => u.cppType).join(", ")}>;`);
  out.push(`${v.name} fromJson_${v.name}(const QJsonValue& val);`);
  out.push(`QJsonValue toJson_${v.name}(const ${v.name}& val);`);
  out.push("");
}

function emitEnumSource(out: string[], e: EnumDecl): void {
  out.push(`QString toJsonString(${e.name} value) {`);
  out.push("    switch (value) {");
  for (const entry of e.entries) {
    out.push(
      `    case ${e.name}::${entry.cppName}: return QStringLiteral(${cppStringLiteral(entry.jsonValue)});`
    );
  }
  out.push("    }");
  out.push("    return QString();");
  out.push("}", "");

  out.push(`std::optional<${e.name}> fromJsonString_${e.name}(const QString& value) {`);
  for (const entry of e.entries) {
    out.push(
      `    if (value == QStringLiteral(${cppStringLiteral(entry.jsonValue)})) return ${e.name}::${entry.cppName};`
    );
  }
  out.push("    return std::nullopt;");
  out.push("}", "");
}

function getStructLiteralFields(s: StructDecl): Array<{ jsonKey: string; value: string | number | boolean }> {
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

function emitDiscriminatorCheck(
  varExpr: string,
  value: string | number | boolean
): string {
  if (typeof value === "string") {
    return `${varExpr}.isString() && ${varExpr}.toString() == QStringLiteral(${cppStringLiteral(value)})`;
  }
  if (typeof value === "boolean") {
    return `${varExpr}.isBool() && ${varExpr}.toBool() == ${value ? "true" : "false"}`;
  }
  return `${varExpr}.isDouble() && ${varExpr}.toDouble() == ${formatDouble(value)}`;
}

function emitVariantSource(
  out: string[],
  v: VariantDecl,
  structByName: ReadonlyMap<string, StructDecl>
): void {
  out.push(`${v.name} fromJson_${v.name}(const QJsonValue& val) {`);
  if (v.discriminator) {
    out.push("    if (val.isObject()) {");
    out.push("        const QJsonObject obj = val.toObject();");
    out.push(
      `        const QJsonValue disc = obj.value(QStringLiteral(${cppStringLiteral(v.discriminator)}));`
    );
    for (const opt of v.options) {
      if (opt.discriminatorValue === undefined) continue;
      out.push(`        if (${emitDiscriminatorCheck("disc", opt.discriminatorValue)}) {`);
      out.push(`            return ${emitFromJsonValueExpr("val", opt.typeNode)};`);
      out.push("        }");
    }
    out.push("    }");
  } else {
    const ordered = [...v.options].sort((a, b) => {
      const score = (t: TypeIR): number => {
        if (t.kind === "struct") {
          const decl = structByName.get(t.name);
          return decl && getStructLiteralFields(decl).length > 0 ? 0 : 1;
        }
        return 0;
      };
      return score(a.typeNode) - score(b.typeNode);
    });

    for (const opt of ordered) {
      const t = opt.typeNode;
      if (t.kind === "enum") {
        out.push("    if (val.isString()) {");
        out.push(`        if (const auto parsed = fromJsonString_${t.name}(val.toString())) {`);
        out.push("            return *parsed;");
        out.push("        }");
        out.push("    }");
      } else if (t.kind === "variant") {
        out.push("    {");
        out.push(`        auto parsed = fromJson_${t.name}(val);`);
        out.push("        if (!std::holds_alternative<QJsonValue>(parsed)) {");
        out.push("            return parsed;");
        out.push("        }");
        out.push("    }");
      } else if (t.kind === "struct") {
        const decl = structByName.get(t.name);
        const literals = decl ? getStructLiteralFields(decl) : [];
        if (literals.length > 0) {
          out.push("    if (val.isObject()) {");
          out.push("        const QJsonObject obj = val.toObject();");
          const checks = literals
            .map((lit) =>
              emitDiscriminatorCheck(
                `obj.value(QStringLiteral(${cppStringLiteral(lit.jsonKey)}))`,
                lit.value
              )
            )
            .join(" && ");
          out.push(`        if (${checks}) {`);
          out.push(`            return ${t.name}::fromJson(obj);`);
          out.push("        }");
          out.push("    }");
        } else {
          out.push(`    if (val.isObject()) { return ${t.name}::fromJson(val.toObject()); }`);
        }
      } else {
        const cond = emitJsonTypePredicate("val", t);
        out.push(`    if (${cond}) { return ${emitFromJsonValueExpr("val", t)}; }`);
      }
    }
  }
  out.push("    return val;");
  out.push("}", "");

  const unique = getUniqueVariantOptions(v);
  out.push(`QJsonValue toJson_${v.name}(const ${v.name}& val) {`);
  out.push("    return std::visit([](const auto& item) -> QJsonValue {");
  out.push("        using T = std::decay_t<decltype(item)>;");
  unique.forEach((opt, idx) => {
    const branch = idx === 0 ? "if constexpr" : "else if constexpr";
    out.push(`        ${branch} (std::is_same_v<T, ${opt.cppType}>) {`);
    out.push(`            return ${emitToJsonValueExpr("item", opt.typeNode)};`);
    out.push("        }");
  });
  out.push("        return QJsonValue();");
  out.push("    }, val);");
  out.push("}", "");
}

function emitJsonTypePredicate(varName: string, t: TypeIR): string {
  switch (t.kind) {
    case "string":
      return t.literal !== undefined
        ? `(${varName}.isString() && ${varName}.toString() == QStringLiteral(${cppStringLiteral(t.literal)}))`
        : `${varName}.isString()`;
    case "enum":
      return `(${varName}.isString() && fromJsonString_${t.name}(${varName}.toString()).has_value())`;
    case "number":
      return t.isInt
        ? `(${varName}.isDouble() && ${varName}.toDouble() == static_cast<double>(${varName}.toInteger()))`
        : `${varName}.isDouble()`;
    case "boolean":
      return t.literal !== undefined
        ? `(${varName}.isBool() && ${varName}.toBool() == ${t.literal ? "true" : "false"})`
        : `${varName}.isBool()`;
    case "null":
      return `${varName}.isNull()`;
    case "struct":
    case "indirect":
      return `${varName}.isObject()`;
    case "array":
      return `${varName}.isArray()`;
    case "map": {
      const valPred = emitJsonTypePredicate("mv", t.value);
      if (valPred === "true") {
        return `${varName}.isObject()`;
      }
      return `[&]() { if (!(${varName}).isObject()) return false; const QJsonObject mo = (${varName}).toObject(); for (auto mit = mo.constBegin(); mit != mo.constEnd(); ++mit) { const QJsonValue mv = mit.value(); if (!(${valPred})) return false; } return true; }()`;
    }
    case "tuple":
      return `(${varName}.isArray() && ${varName}.toArray().size() == ${t.items.length})`;
    case "nullable":
      return `(${varName}.isNull() || (${emitJsonTypePredicate(varName, t.inner)}))`;
    default:
      return "true";
  }
}

function emitFromJsonValueExpr(expr: string, t: TypeIR): string {
  switch (t.kind) {
    case "string":
      return t.boxed ? `Box<QString>(${expr}.toString())` : `${expr}.toString()`;
    case "number":
      return t.isInt ? `static_cast<int64_t>(${expr}.toInteger())` : `${expr}.toDouble()`;
    case "boolean":
      return `${expr}.toBool()`;
    case "null":
      return "nullptr";
    case "enum":
      return `fromJsonString_${t.name}(${expr}.toString()).value_or(${t.name}{})`;
    case "struct":
      return `${t.name}::fromJson(${expr}.toObject())`;
    case "indirect":
      return `Indirect<${t.name}>(${t.name}::fromJson(${expr}.toObject()))`;
    case "variant":
      return `fromJson_${t.name}(${expr})`;
    case "jsonValue":
      return expr;
    case "custom":
      return t.meta.fromJson ? `${t.meta.fromJson}(${expr})` : expr;
    case "nullable":
      return `${expr}.isNull() ? std::nullopt : std::optional<${cppTypeOf(t.inner)}>(${emitFromJsonValueExpr(expr, t.inner)})`;
    case "array": {
      const elemCpp = cppTypeOf(t.element);
      if (t.container === "rows") {
        return `[&]() { const QJsonArray a = ${expr}.toArray(); if (a.isEmpty()) return Rows<${elemCpp}>{}; std::vector<Box<${elemCpp}>> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(Box<${elemCpp}>(${emitFromJsonValueExpr("el", t.element)})); } return Rows<${elemCpp}>(v.begin(), v.end()); }()`;
      }
      if (t.container === "list") {
        return `[&]() { const QJsonArray a = ${expr}.toArray(); if (a.isEmpty()) return List<${elemCpp}>{}; std::vector<${elemCpp}> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(${emitFromJsonValueExpr("el", t.element)}); } return List<${elemCpp}>(v.begin(), v.end()); }()`;
      }
      return `[&]() { std::vector<${elemCpp}> v; const QJsonArray a = ${expr}.toArray(); v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(${emitFromJsonValueExpr("el", t.element)}); } return v; }()`;
    }
    case "map": {
      const valCpp = cppTypeOf(t.value);
      return `[&]() { Map<${valCpp}> m; const QJsonObject o = ${expr}.toObject(); for (auto mit = o.constBegin(); mit != o.constEnd(); ++mit) { const QJsonValue mv = mit.value(); m.emplace(mit.key(), ${emitFromJsonValueExpr("mv", t.value)}); } return m; }()`;
    }
    case "tuple": {
      const tupleType = cppTypeOf(t);
      const elems = t.items.map((item, i) => emitFromJsonValueExpr(`a.at(${i})`, item)).join(", ");
      return `[&]() { const QJsonArray a = ${expr}.toArray(); return ${tupleType}{${elems}}; }()`;
    }
  }
}

function emitToJsonValueExpr(expr: string, t: TypeIR): string {
  switch (t.kind) {
    case "string":
      return t.boxed ? `QJsonValue((${expr}).get())` : `QJsonValue(${expr})`;
    case "boolean":
      return `QJsonValue(${expr})`;
    case "null":
      return "QJsonValue(QJsonValue::Null)";
    case "number":
      return t.isInt
        ? `QJsonValue(static_cast<qint64>(${expr}))`
        : `QJsonValue(${expr})`;
    case "enum":
      return `QJsonValue(toJsonString(${expr}))`;
    case "struct":
      return `QJsonValue((${expr}).toJson())`;
    case "indirect":
      return `[&]() { const auto& p = (${expr}); return p ? QJsonValue(p->toJson()) : QJsonValue(QJsonValue::Null); }()`;
    case "variant":
      return `toJson_${t.name}(${expr})`;
    case "jsonValue":
      return expr;
    case "custom":
      return t.meta.toJson ? `${t.meta.toJson}(${expr})` : expr;
    case "nullable":
      return `[&]() { const auto& opt = (${expr}); return opt.has_value() ? ${emitToJsonValueExpr("*opt", t.inner)} : QJsonValue(QJsonValue::Null); }()`;
    case "array": {
      if (t.container === "rows") {
        return `[&]() { QJsonArray a; for (const auto& el : (${expr})) { a.append(${emitToJsonValueExpr("el.get()", t.element)}); } return QJsonValue(a); }()`;
      }
      return `[&]() { QJsonArray a; for (const auto& el : (${expr})) { a.append(${emitToJsonValueExpr("el", t.element)}); } return QJsonValue(a); }()`;
    }
    case "map":
      return `[&]() { QJsonObject o; for (const auto& [mk, mv] : (${expr})) { o.insert(mk, ${emitToJsonValueExpr("mv", t.value)}); } return QJsonValue(o); }()`;
    case "tuple": {
      const appends = t.items
        .map((item, i) => `a.append(${emitToJsonValueExpr(`std::get<${i}>(tup)`, item)});`)
        .join(" ");
      return `[&]() { const auto& tup = (${expr}); QJsonArray a; ${appends} return QJsonValue(a); }()`;
    }
  }
}

function emitFieldParseBody(out: string[], f: FieldDecl): void {
  const indent = "            ";
  const clearOmitted =
    f.nonOptionalBitIndex !== undefined
      ? `out.setOmitted(${fieldEnumOf(f)}, false);`
      : "";
  const rawBaseCpp = cppTypeOf(f.typeNode);
  const valueBaseCpp = f.boxedSubObject ? `Box<${rawBaseCpp}>` : rawBaseCpp;
  const wrapBox = (expr: string): string =>
    f.boxedSubObject ? `Box<${rawBaseCpp}>(${expr})` : expr;

  const target = f.cold ? `cold.${f.cppName}` : `out.${f.cppName}`;
  if (f.cold) out.push(`${indent}coldTouched = true;`);
  const assignParsed = (parsedExpr: string, extraIndent: string): void => {
    const wrapped = wrapBox(parsedExpr);
    if (f.optional && f.nullable) {
      out.push(`${extraIndent}${target} = Nullable<${valueBaseCpp}>{${wrapped}};`);
    } else {
      out.push(`${extraIndent}${target} = ${wrapped};`);
    }
    if (clearOmitted) {
      out.push(`${extraIndent}${clearOmitted}`);
    }
  };

  if (f.nullable) {
    out.push(`${indent}if (val.isNull()) {`);
    if (f.optional) {
      out.push(`${indent}    ${target} = Nullable<${valueBaseCpp}>{std::nullopt};`);
    } else {
      out.push(`${indent}    ${target} = std::nullopt;`);
      if (clearOmitted) {
        out.push(`${indent}    ${clearOmitted}`);
      }
    }
    out.push(`${indent}} else {`);
    emitTypedValueAssign(out, f, `${indent}    `, assignParsed);
    out.push(`${indent}}`);
  } else {
    emitTypedValueAssign(out, f, indent, assignParsed);
  }
}

function emitTypedValueAssign(
  out: string[],
  f: FieldDecl,
  indent: string,
  assignParsed: (parsedExpr: string, extraIndent: string) => void
): void {
  if (f.typeNode.kind === "enum") {
    out.push(`${indent}if (val.isString()) {`);
    out.push(`${indent}    if (const auto parsed = fromJsonString_${f.typeNode.name}(val.toString())) {`);
    assignParsed("*parsed", `${indent}        `);
    out.push(`${indent}    } else {`);
    out.push(`${indent}        out.extras.insert(key, val);`);
    out.push(`${indent}    }`);
    out.push(`${indent}} else {`);
    out.push(`${indent}    out.extras.insert(key, val);`);
    out.push(`${indent}}`);
    return;
  }

  const pred = emitJsonTypePredicate("val", f.typeNode);
  if (pred === "true") {
    assignParsed(emitFromJsonValueExpr("val", f.typeNode), indent);
  } else {
    out.push(`${indent}if (${pred}) {`);
    assignParsed(emitFromJsonValueExpr("val", f.typeNode), `${indent}    `);
    out.push(`${indent}} else {`);
    out.push(`${indent}    out.extras.insert(key, val);`);
    out.push(`${indent}}`);
  }
}

function emitStructSource(
  out: string[],
  s: StructDecl,
  patchableStructs: ReadonlySet<string>
): void {
  if (s.coldName) {
    out.push(`const ${s.coldName}& ${s.coldName}::empty() {`);
    out.push("    // Immutable after its first use; no code writes it.");
    out.push(`    static const ${s.coldName} value{};`);
    out.push("    return value;");
    out.push("}", "");
  }
  out.push(`${s.name} ${s.name}::fromJson(const QJsonObject& obj) {`);
  out.push(`    ${s.name} out;`);
  if (s.nonOptionalCount > 0) {
    out.push("    out.omittedFields_.set();");
  }
  if (s.coldName) {
    out.push(`    ${s.coldName} cold;`);
    out.push("    bool coldTouched = false;");
  }
  out.push("    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {");
  out.push("        const QString& key = it.key();");
  out.push("        const QJsonValue& val = it.value();");

  if (s.fields.length === 0) {
    out.push("        out.extras.insert(key, val);");
  } else {
    s.fields.forEach((f, idx) => {
      const branch = idx === 0 ? "if" : "else if";
      out.push(`        ${branch} (key == QStringLiteral(${cppStringLiteral(f.jsonKey)})) {`);
      emitFieldParseBody(out, f);
      out.push("        }");
    });
    out.push("        else {");
    out.push("            out.extras.insert(key, val);");
    out.push("        }");
  }

  out.push("    }");
  if (s.coldName) {
    out.push("    if (coldTouched) { out.cold_.assign(std::move(cold)); }");
  }
  out.push("    return out;");
  out.push("}", "");

  out.push(`QJsonObject ${s.name}::toJson() const {`);
  out.push("    QJsonObject obj = extras;");
  for (const f of s.fields) {
    const ref = memberRead(f);
    if (f.optional && f.nullable) {
      const valueExpr = f.boxedSubObject ? `(${ref}->value->get())` : `*${ref}->value`;
      out.push(`    if (${ref}.has_value()) {`);
      out.push(`        if (${ref}->value.has_value()) {`);
      out.push(
        `            obj.insert(QStringLiteral(${cppStringLiteral(f.jsonKey)}), ${emitToJsonValueExpr(valueExpr, f.typeNode)});`
      );
      out.push("        } else {");
      out.push(
        `            obj.insert(QStringLiteral(${cppStringLiteral(f.jsonKey)}), QJsonValue(QJsonValue::Null));`
      );
      out.push("        }");
      out.push("    }");
    } else if (f.optional) {
      const valueExpr = f.boxedSubObject ? `(${ref}->get())` : `*${ref}`;
      out.push(`    if (${ref}.has_value()) {`);
      out.push(
        `        obj.insert(QStringLiteral(${cppStringLiteral(f.jsonKey)}), ${emitToJsonValueExpr(valueExpr, f.typeNode)});`
      );
      out.push("    }");
    } else if (f.nullable) {
      const valueExpr = f.boxedSubObject ? `(${ref}->get())` : `*${ref}`;
      out.push(`    if (has(${fieldEnumOf(f)})) {`);
      out.push(`        if (${ref}.has_value()) {`);
      out.push(
        `            obj.insert(QStringLiteral(${cppStringLiteral(f.jsonKey)}), ${emitToJsonValueExpr(valueExpr, f.typeNode)});`
      );
      out.push("        } else {");
      out.push(
        `            obj.insert(QStringLiteral(${cppStringLiteral(f.jsonKey)}), QJsonValue(QJsonValue::Null));`
      );
      out.push("        }");
      out.push("    }");
    } else {
      out.push(`    if (has(${fieldEnumOf(f)})) {`);
      out.push(
        `        obj.insert(QStringLiteral(${cppStringLiteral(f.jsonKey)}), ${emitToJsonValueExpr(ref, f.typeNode)});`
      );
      out.push("    }");
    }
  }
  out.push("    return obj;");
  out.push("}", "");

  if (patchableStructs.has(s.name)) {
    emitApplyPatchSource(out, s);
  }
}

// ── Top-Level Generator & Artifact Sync ──────────────────────────────────────

export function generateFromSchemas(
  roots: Array<{ name: string; schema: unknown }>,
  options: WalkOptions = {}
): GeneratedCppFiles {
  const walk = walkZodSchema(roots, options);
  if (walk.findings.length > 0) {
    const lines = walk.findings.map(
      (f, i) => `  ${i + 1}. [${f.kind}] ${f.path} (${f.schemaName}, def=${f.defType}): ${f.detail}`
    );
    throw new Error(
      `Cannot generate C++: found ${walk.findings.length} unannotated node(s) requiring .meta({ cpp: { ... } }):\n${lines.join("\n")}`
    );
  }
  const missingClients = walk.skippedRefinements.filter(
    (r) => typeof r.client !== "string" || r.client.trim().length === 0
  );
  if (missingClients.length > 0) {
    const lines = missingClients.map(
      (r, i) => `  ${i + 1}. ${r.path}#${r.index} (${r.schemaName}, ${r.kind})`
    );
    throw new Error(
      `Cannot generate C++: ${missingClients.length} skipped refinement(s) missing a client field (D16):\n${lines.join("\n")}`
    );
  }
  const files = emitCpp(walk, options.config);
  if (!files.header.trim() || !files.source.trim() || !files.skippedRefinementsJson.trim() || !files.getterCheck.trim()) {
    throw new Error("Generator produced empty output.");
  }
  return files;
}

export function syncGeneratedArtifacts(
  files: GeneratedCppFiles,
  outDir: string,
  check: boolean,
  config: CodegenConfig = {}
): void {
  const headerFileName = config.headerFileName ?? "Schema.h";
  const sourceFileName = config.sourceFileName ?? "Schema.cpp";
  const getterCheckFileName = config.getterCheckFileName ?? "GetterCheck.h";
  const regenerateCommand = config.regenerateCommand ?? "generate:schema-cpp";

  const artifacts: Array<[string, string]> = [
    [headerFileName, files.header],
    [sourceFileName, files.source],
    [getterCheckFileName, files.getterCheck],
    ["skipped-refinements.json", files.skippedRefinementsJson]
  ];

  for (const [fileName, expected] of artifacts) {
    if (!expected.trim()) {
      throw new Error(`Refusing empty generated output for ${fileName}`);
    }
    const targetPath = resolve(outDir, fileName);
    if (check) {
      let actual: string;
      try {
        actual = readFileSync(targetPath, "utf8");
      } catch {
        throw new Error(`Generated file missing: ${targetPath}`);
      }
      if (!actual.trim()) {
        throw new Error(`Generated file is empty: ${targetPath}`);
      }
      if (actual !== expected) {
        throw new Error(
          `Generated file is out of date: ${targetPath}. Run \`npm run ${regenerateCommand}\`.`
        );
      }
    } else {
      mkdirSync(outDir, { recursive: true });
      writeFileSync(targetPath, expected, "utf8");
    }
  }
}
