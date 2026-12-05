/**
 * Qt-free portable C++20 + `nlohmann::json` code & `constexpr` reflection
 * emitter consuming the shared Zod v4 IR (`zod-cpp-ir.ts`).
 *
 * Emits:
 * - Typed C++20 structs/enums/variants with `fromJson` / `toJson` (`*.h`, `*.cpp`)
 * - Header-only `constexpr` field/struct/enum reflection descriptors (`*Reflection.h`)
 * - Skipped refinement manifest (`skipped-refinements.json`)
 *
 * Zero Qt dependencies: compiles under `Portable.cmake`, headless workers, and
 * Emscripten WASM.
 */

import {
  cppStringLiteral,
  formatDouble,
  getStructLiteralFields,
  type EnumDecl,
  type FieldDecl,
  type StructDecl,
  type TypeIR,
  type VariantDecl,
  type WalkResult
} from "./zod-cpp-ir.js";

export interface PortableEmitOptions {
  headerFileName: string;
  codecHeaderFileName?: string;
  reflectionFileName: string;
  namespaceName: string;
  sourceLabel: string;
  regenerateCommand: string;
  validationPolicy?: string;
}

export interface GeneratedPortableCppFiles {
  header: string;
  codecHeader: string;
  source: string;
  reflectionHeader: string;
  skippedRefinementsJson: string;
}

export interface VariantOptionReflectionEntry {
  structName: string;
  discriminatorValues: string[];
}

export interface VariantReflectionEntry {
  name: string;
  discriminatorField: string;
  options: VariantOptionReflectionEntry[];
}

export function portableCppTypeOf(t: TypeIR): string {
  switch (t.kind) {
    case "string":
      return "std::string";
    case "number":
      return t.isInt ? "int64_t" : "double";
    case "boolean":
      return "bool";
    case "enum":
    case "struct":
    case "variant":
      return t.name;
    case "indirect":
      return `std::shared_ptr<const ${t.name}>`;
    case "array": {
      const vec = `std::vector<${portableCppTypeOf(t.element)}>`;
      return t.shared ? `std::shared_ptr<const ${vec}>` : vec;
    }
    case "map":
      return `std::map<std::string, ${portableCppTypeOf(t.value)}>`;
    case "tuple": {
      if (
        t.items.length > 0 &&
        t.items.every((item) => portableCppTypeOf(item) === portableCppTypeOf(t.items[0]))
      ) {
        return `std::array<${portableCppTypeOf(t.items[0])}, ${t.items.length}>`;
      }
      return `std::tuple<${t.items.map(portableCppTypeOf).join(", ")}>`;
    }
    case "jsonValue":
      return "OpaqueJson";
    case "nullable":
      return `std::optional<${portableCppTypeOf(t.inner)}>`;
    case "custom":
      return t.cppType ?? "OpaqueJson";
  }
}

function fieldCppTypeOf(f: FieldDecl): string {
  const baseCpp = portableCppTypeOf(f.typeNode);
  if (f.nullable && f.optional) {
    return `std::optional<Nullable<${baseCpp}>>`;
  }
  if (f.optional || f.nullable) {
    return `std::optional<${baseCpp}>`;
  }
  return baseCpp;
}

function formatScalarDefault(
  value: unknown,
  typeNode: TypeIR,
  enums: readonly EnumDecl[]
): string | undefined {
  if (typeNode.kind === "string" && typeof value === "string") {
    return `std::string(${cppStringLiteral(value)})`;
  }
  if (typeNode.kind === "number" && typeof value === "number" && Number.isFinite(value)) {
    return typeNode.isInt ? `${Math.trunc(value)}` : formatDouble(value);
  }
  if (typeNode.kind === "boolean" && typeof value === "boolean") {
    return value ? "true" : "false";
  }
  if (typeNode.kind === "enum" && typeof value === "string") {
    const decl = enums.find((e) => e.name === typeNode.name);
    const entry = decl?.entries.find((en) => en.jsonValue === value);
    if (entry) return `${typeNode.name}::${entry.cppName}`;
  }
  return undefined;
}

function formatPortableDefaultExpr(
  f: FieldDecl,
  enums: readonly EnumDecl[]
): string | undefined {
  if (!f.hasDefault || f.defaultValue === undefined || typeof f.defaultValue === "function") {
    return undefined;
  }
  const value = f.defaultValue;
  const baseCpp = portableCppTypeOf(f.typeNode);

  if (value === null && f.nullable) {
    return f.optional ? `Nullable<${baseCpp}>{std::nullopt}` : "std::nullopt";
  }

  let expr = formatScalarDefault(value, f.typeNode, enums);

  if (expr === undefined && f.typeNode.kind === "array" && Array.isArray(value) && value.length === 0) {
    expr = f.typeNode.shared
      ? `std::make_shared<const std::vector<${portableCppTypeOf(f.typeNode.element)}>>()`
      : "{}";
  } else if (
    expr === undefined &&
    f.typeNode.kind === "map" &&
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value).length === 0
  ) {
    expr = "{}";
  } else if (
    expr === undefined &&
    f.typeNode.kind === "tuple" &&
    Array.isArray(value) &&
    value.length === f.typeNode.items.length
  ) {
    const parts: string[] = [];
    let ok = true;
    for (let i = 0; i < f.typeNode.items.length; i++) {
      const part = formatScalarDefault(value[i], f.typeNode.items[i], enums);
      if (part === undefined) {
        ok = false;
        break;
      }
      parts.push(part);
    }
    if (ok) {
      expr = `${baseCpp}{${parts.join(", ")}}`;
    }
  }

  if (expr === undefined) return undefined;
  if (f.nullable && f.optional) return `Nullable<${baseCpp}>{${expr}}`;
  return expr;
}

function getUniqueVariantOptions(
  v: VariantDecl
): Array<{ cppType: string; typeNode: TypeIR }> {
  const unique: Array<{ cppType: string; typeNode: TypeIR }> = [];
  const seen = new Set<string>();
  for (const opt of v.options) {
    const t = portableCppTypeOf(opt.typeNode);
    if (!seen.has(t)) {
      seen.add(t);
      unique.push({ cppType: t, typeNode: opt.typeNode });
    }
  }
  if (!seen.has("OpaqueJson")) {
    unique.push({ cppType: "OpaqueJson", typeNode: { kind: "jsonValue" } });
  }
  return unique;
}

function emitStructHeader(
  out: string[],
  s: StructDecl,
  enums: readonly EnumDecl[]
): void {
  out.push(`struct ${s.name} {`);
  for (const f of s.fields) {
    const cppType = fieldCppTypeOf(f);
    const defaultExpr = formatPortableDefaultExpr(f, enums);
    if (defaultExpr !== undefined) {
      out.push(`    ${cppType} ${f.cppName} = ${defaultExpr};`);
    } else if (f.sharedCollection && !f.optional && !f.nullable) {
      const elemType =
        f.typeNode.kind === "array" ? portableCppTypeOf(f.typeNode.element) : "OpaqueJson";
      out.push(
        `    ${cppType} ${f.cppName} = std::make_shared<const std::vector<${elemType}>>();`
      );
    } else {
      out.push(`    ${cppType} ${f.cppName}{};`);
    }
  }
  if (!s.isStrict) {
    out.push("    std::map<std::string, OpaqueJson> extras{};");
  }
  if (s.nonOptionalCount > 0) {
    for (const f of s.fields) {
      if (f.nonOptionalBitIndex !== undefined) {
        out.push(`    static constexpr std::size_t kOmitted_${f.cppName} = ${f.nonOptionalBitIndex};`);
      }
    }
    out.push(`    std::bitset<${s.nonOptionalCount}> omittedFields_{};`);
  }
  out.push("");
  out.push(`    bool operator==(const ${s.name}&) const = default;`);
  out.push("};", "");
}

function emitStructCodecHeader(out: string[], s: StructDecl): void {
  out.push(`${s.name} fromJson_${s.name}(const nlohmann::json& obj);`);
  out.push(`nlohmann::json toJson(const ${s.name}& value);`);
  out.push(`nlohmann::json toJson_${s.name}(const ${s.name}& value);`);
}

function emitVariantHeader(out: string[], v: VariantDecl): void {
  const unique = getUniqueVariantOptions(v);
  out.push(`using ${v.name} = std::variant<${unique.map((u) => u.cppType).join(", ")}>;`);
  out.push("");
}

function variantSignatureOf(v: VariantDecl): string {
  return getUniqueVariantOptions(v)
    .map((u) => u.cppType)
    .join(", ");
}

function emitVariantCodecHeader(out: string[], v: VariantDecl, emitOverload: boolean): void {
  out.push(`${v.name} fromJson_${v.name}(const nlohmann::json& val);`);
  out.push(`nlohmann::json toJson_${v.name}(const ${v.name}& val);`);
  if (emitOverload) {
    out.push(`nlohmann::json toJson(const ${v.name}& val);`);
  }
}

function emitEnumSource(out: string[], e: EnumDecl): void {
  out.push(`std::string_view toJsonString(${e.name} value) noexcept {`);
  out.push("    switch (value) {");
  for (const entry of e.entries) {
    out.push(`    case ${e.name}::${entry.cppName}: return ${cppStringLiteral(entry.jsonValue)};`);
  }
  out.push("    }");
  out.push('    return "";');
  out.push("}", "");

  out.push(`std::optional<${e.name}> fromJsonString_${e.name}(std::string_view value) noexcept {`);
  for (const entry of e.entries) {
    out.push(`    if (value == ${cppStringLiteral(entry.jsonValue)}) return ${e.name}::${entry.cppName};`);
  }
  out.push("    return std::nullopt;");
  out.push("}", "");
}

function emitDiscriminatorCheck(
  varExpr: string,
  value: string | number | boolean
): string {
  if (typeof value === "string") {
    return `${varExpr}.is_string() && ${varExpr}.get_ref<const std::string&>() == ${cppStringLiteral(value)}`;
  }
  if (typeof value === "boolean") {
    return `${varExpr}.is_boolean() && ${varExpr}.get<bool>() == ${value ? "true" : "false"}`;
  }
  return `${varExpr}.is_number() && ${varExpr}.get<double>() == ${formatDouble(value)}`;
}

function emitJsonTypePredicate(varName: string, t: TypeIR): string {
  switch (t.kind) {
    case "string":
    case "enum":
      return `${varName}.is_string()`;
    case "number":
      return `${varName}.is_number()`;
    case "boolean":
      return `${varName}.is_boolean()`;
    case "struct":
    case "indirect":
    case "map":
      return `${varName}.is_object()`;
    case "array":
      return `${varName}.is_array()`;
    case "tuple":
      return `(${varName}.is_array() && ${varName}.size() == ${t.items.length})`;
    default:
      return "true";
  }
}

function emitFromJsonValueExpr(expr: string, t: TypeIR): string {
  switch (t.kind) {
    case "string":
      return t.trim
        ? `detail::trimString(${expr}.get_ref<const std::string&>())`
        : `${expr}.get<std::string>()`;
    case "number":
      return t.isInt ? `detail::toInt64(${expr})` : `${expr}.get<double>()`;
    case "boolean":
      return `${expr}.get<bool>()`;
    case "enum":
      return `detail::requireEnum<${t.name}>(${expr}, fromJsonString_${t.name}, ${cppStringLiteral(t.name)})`;
    case "struct":
      return `fromJson_${t.name}(${expr})`;
    case "indirect":
      return `std::make_shared<const ${t.name}>(fromJson_${t.name}(${expr}))`;
    case "variant":
      return `fromJson_${t.name}(${expr})`;
    case "jsonValue":
      return `fromJson_OpaqueJson(${expr})`;
    case "custom":
      return t.meta.fromJson ? `${t.meta.fromJson}(${expr})` : `fromJson_OpaqueJson(${expr})`;
    case "nullable":
      return `${expr}.is_null() ? std::nullopt : std::optional<${portableCppTypeOf(t.inner)}>(${emitFromJsonValueExpr(expr, t.inner)})`;
    case "array": {
      const elemCpp = portableCppTypeOf(t.element);
      const buildVec = `[&]() { std::vector<${elemCpp}> v; v.reserve(${expr}.size()); for (const auto& el : ${expr}) { v.push_back(${emitFromJsonValueExpr("el", t.element)}); } return v; }()`;
      return t.shared
        ? `std::make_shared<const std::vector<${elemCpp}>>(${buildVec})`
        : buildVec;
    }
    case "map": {
      const valCpp = portableCppTypeOf(t.value);
      return `[&]() { std::map<std::string, ${valCpp}> m; for (const auto& [mk, mv] : ${expr}.items()) { m.emplace(mk, ${emitFromJsonValueExpr("mv", t.value)}); } return m; }()`;
    }
    case "tuple": {
      const tupleType = portableCppTypeOf(t);
      const elems = t.items.map((item, i) => emitFromJsonValueExpr(`${expr}.at(${i})`, item)).join(", ");
      return `${tupleType}{${elems}}`;
    }
  }
}

function emitToJsonValueExpr(expr: string, t: TypeIR): string {
  switch (t.kind) {
    case "string":
    case "boolean":
    case "number":
      return `nlohmann::json(${expr})`;
    case "enum":
      return `nlohmann::json(std::string(toJsonString(${expr})))`;
    case "struct":
      return `toJson_${t.name}(${expr})`;
    case "indirect":
      return `[&]() { const auto& p = (${expr}); return p ? toJson_${t.name}(*p) : nlohmann::json(nullptr); }()`;
    case "variant":
      return `toJson_${t.name}(${expr})`;
    case "jsonValue":
      return `toJson(${expr})`;
    case "custom":
      return t.meta.toJson ? `${t.meta.toJson}(${expr})` : `toJson(${expr})`;
    case "nullable":
      return `[&]() { const auto& opt = (${expr}); return opt.has_value() ? ${emitToJsonValueExpr("*opt", t.inner)} : nlohmann::json(nullptr); }()`;
    case "array": {
      if (t.shared) {
        return `[&]() { nlohmann::json a = nlohmann::json::array(); const auto& ptr = (${expr}); if (ptr) { for (const auto& el : *ptr) { a.push_back(${emitToJsonValueExpr("el", t.element)}); } } return a; }()`;
      }
      return `[&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (${expr})) { a.push_back(${emitToJsonValueExpr("el", t.element)}); } return a; }()`;
    }
    case "map":
      return `[&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (${expr})) { o[mk] = ${emitToJsonValueExpr("mv", t.value)}; } return o; }()`;
    case "tuple": {
      const appends = t.items
        .map((item, i) => `a.push_back(${emitToJsonValueExpr(`std::get<${i}>(tup)`, item)});`)
        .join(" ");
      return `[&]() { const auto& tup = (${expr}); nlohmann::json a = nlohmann::json::array(); ${appends} return a; }()`;
    }
  }
}

function emitVariantSource(
  out: string[],
  v: VariantDecl,
  structByName: ReadonlyMap<string, StructDecl>,
  emitOverload: boolean
): void {
  out.push(`${v.name} fromJson_${v.name}(const nlohmann::json& val) {`);
  if (v.discriminator) {
    out.push("    if (val.is_object()) {");
    out.push(`        const auto discIt = val.find(${cppStringLiteral(v.discriminator)});`);
    out.push("        if (discIt != val.end()) {");
    out.push("            const auto& disc = *discIt;");
    for (const opt of v.options) {
      if (opt.discriminatorValue === undefined) continue;
      out.push(`            if (${emitDiscriminatorCheck("disc", opt.discriminatorValue)}) {`);
      out.push(`                return ${emitFromJsonValueExpr("val", opt.typeNode)};`);
      out.push("            }");
    }
    out.push("        }");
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
        out.push("    if (val.is_string()) {");
        out.push(
          `        if (const auto parsed = fromJsonString_${t.name}(val.get_ref<const std::string&>())) {`
        );
        out.push("            return *parsed;");
        out.push("        }");
        out.push("    }");
      } else if (t.kind === "variant") {
        out.push("    {");
        out.push(`        auto parsed = fromJson_${t.name}(val);`);
        out.push("        if (!std::holds_alternative<OpaqueJson>(parsed)) {");
        out.push("            return parsed;");
        out.push("        }");
        out.push("    }");
      } else if (t.kind === "struct") {
        const decl = structByName.get(t.name);
        const literals = decl ? getStructLiteralFields(decl) : [];
        if (literals.length > 0) {
          out.push("    if (val.is_object()) {");
          const checks = literals
            .map(
              (lit) =>
                `(val.contains(${cppStringLiteral(lit.jsonKey)}) && ${emitDiscriminatorCheck(`val.at(${cppStringLiteral(lit.jsonKey)})`, lit.value)})`
            )
            .join(" && ");
          out.push(`        if (${checks}) {`);
          out.push(`            return fromJson_${t.name}(val);`);
          out.push("        }");
          out.push("    }");
        } else {
          out.push(`    if (val.is_object()) { return fromJson_${t.name}(val); }`);
        }
      } else {
        const cond = emitJsonTypePredicate("val", t);
        out.push(`    if (${cond}) { return ${emitFromJsonValueExpr("val", t)}; }`);
      }
    }
  }
  out.push("    return fromJson_OpaqueJson(val);");
  out.push("}", "");

  const unique = getUniqueVariantOptions(v);
  out.push(`nlohmann::json toJson_${v.name}(const ${v.name}& val) {`);
  out.push("    return std::visit([](const auto& item) -> nlohmann::json {");
  out.push("        using T = std::decay_t<decltype(item)>;");
  unique.forEach((opt, idx) => {
    const branch = idx === 0 ? "if constexpr" : "else if constexpr";
    out.push(`        ${branch} (std::is_same_v<T, ${opt.cppType}>) {`);
    out.push(`            return ${emitToJsonValueExpr("item", opt.typeNode)};`);
    out.push("        }");
  });
  out.push("        return nlohmann::json(nullptr);");
  out.push("    }, val);");
  out.push("}", "");
  if (emitOverload) {
    out.push(`nlohmann::json toJson(const ${v.name}& val) { return toJson_${v.name}(val); }`, "");
  }
}

function emitTypedValueAssign(
  out: string[],
  f: FieldDecl,
  isStrict: boolean,
  indent: string,
  assignParsed: (parsedExpr: string, extraIndent: string) => void
): void {
  const storeExtra = isStrict ? "" : "out.extras[key] = fromJson_OpaqueJson(val);";
  if (f.typeNode.kind === "enum") {
    out.push(`${indent}if (val.is_string()) {`);
    out.push(
      `${indent}    if (const auto parsed = fromJsonString_${f.typeNode.name}(val.get_ref<const std::string&>())) {`
    );
    assignParsed("*parsed", `${indent}        `);
    if (storeExtra) {
      out.push(`${indent}    } else {`);
      out.push(`${indent}        ${storeExtra}`);
    }
    out.push(`${indent}    }`);
    if (storeExtra) {
      out.push(`${indent}} else {`);
      out.push(`${indent}    ${storeExtra}`);
    }
    out.push(`${indent}}`);
    return;
  }

  const pred = emitJsonTypePredicate("val", f.typeNode);
  if (pred === "true") {
    assignParsed(emitFromJsonValueExpr("val", f.typeNode), indent);
  } else {
    out.push(`${indent}if (${pred}) {`);
    assignParsed(emitFromJsonValueExpr("val", f.typeNode), `${indent}    `);
    if (storeExtra) {
      out.push(`${indent}} else {`);
      out.push(`${indent}    ${storeExtra}`);
    }
    out.push(`${indent}}`);
  }
}

function emitFieldParseBody(
  out: string[],
  structName: string,
  f: FieldDecl,
  isStrict: boolean
): void {
  const indent = "            ";
  const baseCpp = portableCppTypeOf(f.typeNode);
  const clearOmitted =
    f.nonOptionalBitIndex !== undefined
      ? `out.omittedFields_.reset(${structName}::kOmitted_${f.cppName});`
      : "";

  const assignParsed = (parsedExpr: string, extraIndent: string): void => {
    if (f.optional && f.nullable) {
      out.push(`${extraIndent}out.${f.cppName} = Nullable<${baseCpp}>{${parsedExpr}};`);
    } else {
      out.push(`${extraIndent}out.${f.cppName} = ${parsedExpr};`);
    }
    if (clearOmitted) {
      out.push(`${extraIndent}${clearOmitted}`);
    }
  };

  if (f.nullable) {
    out.push(`${indent}if (val.is_null()) {`);
    if (f.optional) {
      out.push(`${indent}    out.${f.cppName} = Nullable<${baseCpp}>{std::nullopt};`);
    } else {
      out.push(`${indent}    out.${f.cppName} = std::nullopt;`);
      if (clearOmitted) {
        out.push(`${indent}    ${clearOmitted}`);
      }
    }
    out.push(`${indent}} else {`);
    emitTypedValueAssign(out, f, isStrict, `${indent}    `, assignParsed);
    out.push(`${indent}}`);
  } else {
    emitTypedValueAssign(out, f, isStrict, indent, assignParsed);
  }
}

function emitStructSource(out: string[], s: StructDecl): void {
  out.push(`${s.name} fromJson_${s.name}(const nlohmann::json& obj) {`);
  out.push(`    ${s.name} out;`);
  if (s.nonOptionalCount > 0) {
    out.push("    out.omittedFields_.set();");
  }
  out.push("    if (!obj.is_object()) { return out; }");
  out.push("    for (const auto& [key, val] : obj.items()) {");

  if (s.fields.length === 0) {
    if (!s.isStrict) {
      out.push("        out.extras[key] = fromJson_OpaqueJson(val);");
    } else {
      out.push("        (void)key; (void)val;");
    }
  } else {
    s.fields.forEach((f, idx) => {
      const branch = idx === 0 ? "if" : "else if";
      out.push(`        ${branch} (key == ${cppStringLiteral(f.jsonKey)}) {`);
      emitFieldParseBody(out, s.name, f, s.isStrict);
      out.push("        }");
    });
    if (!s.isStrict) {
      out.push("        else {");
      out.push("            out.extras[key] = fromJson_OpaqueJson(val);");
      out.push("        }");
    }
  }

  out.push("    }");
  out.push("    return out;");
  out.push("}", "");

  out.push(`nlohmann::json toJson_${s.name}(const ${s.name}& value) {`);
  out.push("    nlohmann::json obj = nlohmann::json::object();");
  if (!s.isStrict) {
    out.push("    for (const auto& [ek, ev] : value.extras) {");
    out.push("        obj[ek] = toJson(ev);");
    out.push("    }");
  } else if (s.fields.length === 0) {
    out.push("    (void)value;");
  }
  for (const f of s.fields) {
    const fieldExpr = `value.${f.cppName}`;
    if (f.optional && f.nullable) {
      out.push(`    if (${fieldExpr}.has_value()) {`);
      out.push(`        if (${fieldExpr}->value.has_value()) {`);
      out.push(
        `            obj[${cppStringLiteral(f.jsonKey)}] = ${emitToJsonValueExpr(`*${fieldExpr}->value`, f.typeNode)};`
      );
      out.push("        } else {");
      out.push(`            obj[${cppStringLiteral(f.jsonKey)}] = nullptr;`);
      out.push("        }");
      out.push("    }");
    } else if (f.optional) {
      out.push(`    if (${fieldExpr}.has_value()) {`);
      out.push(
        `        obj[${cppStringLiteral(f.jsonKey)}] = ${emitToJsonValueExpr(`*${fieldExpr}`, f.typeNode)};`
      );
      out.push("    }");
    } else if (f.nullable) {
      out.push(`    if (!value.omittedFields_.test(${s.name}::kOmitted_${f.cppName})) {`);
      out.push(`        if (${fieldExpr}.has_value()) {`);
      out.push(
        `            obj[${cppStringLiteral(f.jsonKey)}] = ${emitToJsonValueExpr(`*${fieldExpr}`, f.typeNode)};`
      );
      out.push("        } else {");
      out.push(`            obj[${cppStringLiteral(f.jsonKey)}] = nullptr;`);
      out.push("        }");
      out.push("    }");
    } else {
      out.push(`    if (!value.omittedFields_.test(${s.name}::kOmitted_${f.cppName})) {`);
      out.push(
        `        obj[${cppStringLiteral(f.jsonKey)}] = ${emitToJsonValueExpr(fieldExpr, f.typeNode)};`
      );
      out.push("    }");
    }
  }
  out.push("    return obj;");
  out.push("}", "");
  out.push(`nlohmann::json toJson(const ${s.name}& value) { return toJson_${s.name}(value); }`, "");
}

function reflectKindOf(t: TypeIR): string {
  switch (t.kind) {
    case "string":
      return "FieldKind::String";
    case "number":
      return t.isInt ? "FieldKind::Int" : "FieldKind::Double";
    case "boolean":
      return "FieldKind::Bool";
    case "enum":
      return "FieldKind::Enum";
    case "struct":
      return "FieldKind::Struct";
    case "indirect":
      return "FieldKind::Indirect";
    case "variant":
      return "FieldKind::Variant";
    case "array":
      return "FieldKind::Array";
    case "map":
      return "FieldKind::Map";
    case "tuple":
      return "FieldKind::Tuple";
    case "jsonValue":
      return "FieldKind::JsonValue";
    case "nullable":
      return reflectKindOf(t.inner);
    case "custom":
      return "FieldKind::Custom";
  }
}

function reflectTypeNameOf(t: TypeIR): string {
  switch (t.kind) {
    case "enum":
    case "struct":
    case "indirect":
    case "variant":
      return t.name;
    case "array":
      return reflectTypeNameOf(t.element);
    case "map":
      return reflectTypeNameOf(t.value);
    case "nullable":
      return reflectTypeNameOf(t.inner);
    case "tuple":
      return t.items.length > 0 ? reflectTypeNameOf(t.items[0]) : "";
    case "number":
      return t.isInt ? "int64_t" : "double";
    case "string":
      return "string";
    case "boolean":
      return "bool";
    case "custom":
      return t.cppType ?? "json";
    default:
      return "json";
  }
}

function serializeDefaultJson(f: FieldDecl): string {
  if (!f.hasDefault || f.defaultValue === undefined || typeof f.defaultValue === "function") {
    return "";
  }
  try {
    return JSON.stringify(f.defaultValue);
  } catch {
    return "";
  }
}

const PREFERRED_DISCRIMINATOR_KEYS = ["kind", "type", "shape", "dimension"] as const;

function getFieldDiscriminatorValues(
  s: StructDecl,
  jsonKey: string,
  enumMap: ReadonlyMap<string, EnumDecl>
): string[] | undefined {
  const f = s.fields.find((field) => field.jsonKey === jsonKey && !field.optional && !field.nullable);
  if (!f) return undefined;
  if (f.typeNode.kind === "string" && f.typeNode.literal !== undefined) {
    return [f.typeNode.literal];
  }
  if (f.typeNode.kind === "number" && f.typeNode.literal !== undefined) {
    return [String(f.typeNode.literal)];
  }
  if (f.typeNode.kind === "boolean" && f.typeNode.literal !== undefined) {
    return [f.typeNode.literal ? "true" : "false"];
  }
  if (f.typeNode.kind === "enum") {
    const entries = enumMap.get(f.typeNode.name)?.entries.map((entry) => entry.jsonValue) ?? [];
    return entries.length > 0 ? entries : undefined;
  }
  return undefined;
}

export function extractVariantReflectionEntries(walk: WalkResult): VariantReflectionEntry[] {
  const structMap = new Map<string, StructDecl>(walk.structs.map((s) => [s.name, s]));
  const enumMap = new Map<string, EnumDecl>(walk.enums.map((e) => [e.name, e]));
  const entries: VariantReflectionEntry[] = [];

  for (const v of walk.variants) {
    if (v.options.length === 0 || !v.options.every((opt) => opt.typeNode.kind === "struct")) {
      continue;
    }

    const deduped: Array<{ structName: string; structDecl: StructDecl; discriminatorValue?: string | number | boolean }> = [];
    const seenStructs = new Set<string>();
    for (const opt of v.options) {
      if (opt.typeNode.kind !== "struct") continue;
      if (seenStructs.has(opt.typeNode.name)) continue;
      const structDecl = structMap.get(opt.typeNode.name);
      if (!structDecl) continue;
      seenStructs.add(opt.typeNode.name);
      deduped.push({
        structName: opt.typeNode.name,
        structDecl,
        discriminatorValue: opt.discriminatorValue
      });
    }
    if (deduped.length === 0) continue;

    if (v.discriminator) {
      const options: VariantOptionReflectionEntry[] = deduped.map((opt) => {
        if (opt.discriminatorValue !== undefined) {
          return {
            structName: opt.structName,
            discriminatorValues: [String(opt.discriminatorValue)]
          };
        }
        return {
          structName: opt.structName,
          discriminatorValues: getFieldDiscriminatorValues(opt.structDecl, v.discriminator!, enumMap) ?? []
        };
      });
      entries.push({
        name: v.name,
        discriminatorField: v.discriminator,
        options
      });
      continue;
    }

    const candidateKeys: string[] = [];
    const seenKeys = new Set<string>();
    for (const opt of deduped) {
      for (const f of opt.structDecl.fields) {
        if (seenKeys.has(f.jsonKey)) continue;
        if (getFieldDiscriminatorValues(opt.structDecl, f.jsonKey, enumMap)) {
          seenKeys.add(f.jsonKey);
          candidateKeys.push(f.jsonKey);
        }
      }
    }

    let bestKey = "";
    let bestMatchedCount = 0;
    let bestValuesPerOption: string[][] = deduped.map(() => []);

    const rankKey = (key: string): number => {
      const idx = PREFERRED_DISCRIMINATOR_KEYS.indexOf(
        key as (typeof PREFERRED_DISCRIMINATOR_KEYS)[number]
      );
      return idx === -1 ? PREFERRED_DISCRIMINATOR_KEYS.length : idx;
    };

    for (const key of candidateKeys) {
      const perOption: string[][] = [];
      const allValues = new Set<string>();
      let disjoint = true;
      let matchedCount = 0;

      for (const opt of deduped) {
        const vals = getFieldDiscriminatorValues(opt.structDecl, key, enumMap) ?? [];
        if (vals.length > 0) {
          matchedCount++;
          for (const val of vals) {
            if (allValues.has(val)) {
              disjoint = false;
              break;
            }
            allValues.add(val);
          }
        }
        if (!disjoint) break;
        perOption.push(vals);
      }

      if (!disjoint || matchedCount === 0) continue;
      const isComplete = matchedCount === deduped.length;
      const isStrongPartial = matchedCount >= 2 || (deduped.length === 2 && matchedCount === 1);
      if (!isComplete && !isStrongPartial) continue;

      const better =
        matchedCount > bestMatchedCount ||
        (matchedCount === bestMatchedCount &&
          bestKey !== "" &&
          rankKey(key) < rankKey(bestKey));
      if (better) {
        bestKey = key;
        bestMatchedCount = matchedCount;
        bestValuesPerOption = perOption;
      }
    }

    entries.push({
      name: v.name,
      discriminatorField: bestKey,
      options: deduped.map((opt, idx) => ({
        structName: opt.structName,
        discriminatorValues: bestValuesPerOption[idx] ?? []
      }))
    });
  }

  return entries;
}

function emitReflectionHeader(walk: WalkResult, opts: PortableEmitOptions): string {
  const variantEntries = extractVariantReflectionEntries(walk);
  const out: string[] = [
    "// GENERATED FILE — DO NOT EDIT.",
    `// Source of truth: ${opts.sourceLabel}`,
    `// Regenerate with: ${opts.regenerateCommand}`,
    "",
    "#pragma once",
    "",
    "#include <array>",
    "#include <cstdint>",
    "#include <optional>",
    "#include <span>",
    "#include <string_view>",
    "",
    `namespace ${opts.namespaceName}::reflect {`,
    "",
    "enum class FieldKind {",
    "    String,",
    "    Int,",
    "    Double,",
    "    Bool,",
    "    Enum,",
    "    Struct,",
    "    Indirect,",
    "    Variant,",
    "    Array,",
    "    Map,",
    "    Tuple,",
    "    JsonValue,",
    "    Custom,",
    "};",
    "",
    "struct FieldMeta {",
    "    std::string_view jsonKey;",
    "    std::string_view cppName;",
    "    FieldKind kind;",
    "    std::string_view typeName;",
    "    bool optional;",
    "    bool nullable;",
    "    bool hasDefault;",
    "    std::string_view defaultJson;",
    "    bool hasMin;",
    "    double minValue;",
    "    bool minExclusive;",
    "    bool hasMax;",
    "    double maxValue;",
    "    bool maxExclusive;",
    "    int64_t minLength;",
    "    int64_t maxLength;",
    "    int64_t tupleSize;",
    "    std::string_view pattern;",
    "    std::span<const std::string_view> enumValues;",
    "    std::int16_t omittedBitIndex;",
    "};",
    "",
    "struct EnumMeta {",
    "    std::string_view name;",
    "    std::span<const std::string_view> values;",
    "};",
    "",
    "struct StructMeta {",
    "    std::string_view name;",
    "    bool isStrict;",
    "    std::span<const FieldMeta> fields;",
    "};",
    "",
    "struct VariantOptionMeta {",
    "    std::string_view structName;",
    "    std::span<const std::string_view> discriminatorValues;",
    "};",
    "",
    "struct VariantMeta {",
    "    std::string_view name;",
    "    std::string_view discriminatorField;",
    "    std::span<const VariantOptionMeta> options;",
    "};",
    "",
    "namespace detail {"
  ];

  const enumMap = new Map<string, EnumDecl>(walk.enums.map((e) => [e.name, e]));

  for (const e of walk.enums) {
    if (e.entries.length === 0) {
      out.push(`inline constexpr std::span<const std::string_view> kEnum_${e.name}{};`);
    } else {
      const vals = e.entries.map((en) => `std::string_view(${cppStringLiteral(en.jsonValue)})`).join(", ");
      out.push(
        `inline constexpr std::array<std::string_view, ${e.entries.length}> kEnum_${e.name} = {${vals}};`
      );
    }
  }
  if (walk.enums.length > 0) out.push("");

  for (const s of walk.structs) {
    if (s.fields.length === 0) {
      out.push(`inline constexpr std::span<const FieldMeta> kFields_${s.name}{};`);
      continue;
    }
    out.push(`inline constexpr std::array<FieldMeta, ${s.fields.length}> kFields_${s.name} = {{`);
    for (const f of s.fields) {
      const defJson = serializeDefaultJson(f);
      const hasMin = f.constraints.min !== undefined;
      const hasMax = f.constraints.max !== undefined;
      const minLen = f.constraints.exactLength ?? f.constraints.minLength ?? -1;
      const maxLen = f.constraints.exactLength ?? f.constraints.maxLength ?? -1;
      const tupleSize = f.typeNode.kind === "tuple" ? f.typeNode.items.length : -1;
      const enumSpan =
        f.typeNode.kind === "enum" && enumMap.has(f.typeNode.name)
          ? `kEnum_${f.typeNode.name}`
          : "std::span<const std::string_view>{}";
      const omittedBitIndex = f.nonOptionalBitIndex !== undefined ? f.nonOptionalBitIndex : -1;
      out.push(
        `    {${cppStringLiteral(f.jsonKey)}, ${cppStringLiteral(f.cppName)}, ${reflectKindOf(f.typeNode)}, ${cppStringLiteral(reflectTypeNameOf(f.typeNode))}, ${f.optional ? "true" : "false"}, ${f.nullable ? "true" : "false"}, ${defJson.length > 0 ? "true" : "false"}, ${cppStringLiteral(defJson)}, ${hasMin ? "true" : "false"}, ${formatDouble(f.constraints.min ?? 0)}, ${f.constraints.minExclusive ? "true" : "false"}, ${hasMax ? "true" : "false"}, ${formatDouble(f.constraints.max ?? 0)}, ${f.constraints.maxExclusive ? "true" : "false"}, ${Math.trunc(minLen)}, ${Math.trunc(maxLen)}, ${tupleSize}, ${cppStringLiteral(f.constraints.pattern ?? "")}, ${enumSpan}, ${omittedBitIndex}},`
      );
    }
    out.push("}};");
  }
  out.push("");

  for (const v of variantEntries) {
    v.options.forEach((opt, idx) => {
      if (opt.discriminatorValues.length > 0) {
        const vals = opt.discriminatorValues
          .map((val) => `std::string_view(${cppStringLiteral(val)})`)
          .join(", ");
        out.push(
          `inline constexpr std::array<std::string_view, ${opt.discriminatorValues.length}> kVariantDisc_${v.name}_${idx} = {${vals}};`
        );
      }
    });
    out.push(`inline constexpr std::array<VariantOptionMeta, ${v.options.length}> kVariantOptions_${v.name} = {{`);
    v.options.forEach((opt, idx) => {
      const discSpan =
        opt.discriminatorValues.length > 0
          ? `kVariantDisc_${v.name}_${idx}`
          : "std::span<const std::string_view>{}";
      out.push(`    {${cppStringLiteral(opt.structName)}, ${discSpan}},`);
    });
    out.push("}};");
  }
  if (variantEntries.length > 0) out.push("");

  if (walk.enums.length === 0) {
    out.push("inline constexpr std::span<const EnumMeta> kAllEnums{};");
  } else {
    out.push(`inline constexpr std::array<EnumMeta, ${walk.enums.length}> kAllEnums = {{`);
    for (const e of walk.enums) {
      out.push(`    {${cppStringLiteral(e.name)}, kEnum_${e.name}},`);
    }
    out.push("}};");
  }
  out.push("");

  if (walk.structs.length === 0) {
    out.push("inline constexpr std::span<const StructMeta> kAllStructs{};");
  } else {
    out.push(`inline constexpr std::array<StructMeta, ${walk.structs.length}> kAllStructs = {{`);
    for (const s of walk.structs) {
      out.push(
        `    {${cppStringLiteral(s.name)}, ${s.isStrict ? "true" : "false"}, kFields_${s.name}},`
      );
    }
    out.push("}};");
  }
  out.push("");

  if (variantEntries.length === 0) {
    out.push("inline constexpr std::span<const VariantMeta> kAllVariants{};");
  } else {
    out.push(`inline constexpr std::array<VariantMeta, ${variantEntries.length}> kAllVariants = {{`);
    for (const v of variantEntries) {
      out.push(
        `    {${cppStringLiteral(v.name)}, ${cppStringLiteral(v.discriminatorField)}, kVariantOptions_${v.name}},`
      );
    }
    out.push("}};");
  }

  out.push(
    "}  // namespace detail",
    "",
    "constexpr std::span<const EnumMeta> allEnums() noexcept { return detail::kAllEnums; }",
    "constexpr std::span<const StructMeta> allStructs() noexcept { return detail::kAllStructs; }",
    "inline constexpr std::span<const VariantMeta> allVariants() noexcept { return detail::kAllVariants; }",
    "",
    "constexpr std::optional<EnumMeta> findEnumMeta(std::string_view name) noexcept {",
    "    for (const auto& entry : detail::kAllEnums) {",
    "        if (entry.name == name) return entry;",
    "    }",
    "    return std::nullopt;",
    "}",
    "",
    "constexpr std::optional<StructMeta> findStructMeta(std::string_view name) noexcept {",
    "    for (const auto& entry : detail::kAllStructs) {",
    "        if (entry.name == name) return entry;",
    "    }",
    "    return std::nullopt;",
    "}",
    "",
    "inline constexpr std::optional<VariantMeta> findVariantMeta(std::string_view name) noexcept {",
    "    for (const auto& entry : detail::kAllVariants) {",
    "        if (entry.name == name) return entry;",
    "    }",
    "    return std::nullopt;",
    "}",
    "",
    `}  // namespace ${opts.namespaceName}::reflect`,
    ""
  );

  return out.join("\n");
}

export function emitPortableCpp(
  walk: WalkResult,
  opts: PortableEmitOptions
): GeneratedPortableCppFiles {
  const h: string[] = [];
  const codecH: string[] = [];
  const cpp: string[] = [];
  const structByName = new Map<string, StructDecl>(walk.structs.map((s) => [s.name, s]));
  const policy = opts.validationPolicy ?? "validation-only; Schema.cpp enforces strict ingress validation";
  const codecHeaderFileName =
    opts.codecHeaderFileName ?? opts.headerFileName.replace(/\.h$/, "JsonCodec.h");

  const banner = [
    "// GENERATED FILE — DO NOT EDIT.",
    `// Source of truth: ${opts.sourceLabel}`,
    `// Regenerate with: ${opts.regenerateCommand}`,
    ""
  ];

  h.push(...banner);
  h.push(`// Skipped refinements (${policy}): ${walk.skippedRefinements.length}`);
  for (const [idx, ref] of walk.skippedRefinements.entries()) {
    h.push(
      `//   ${idx + 1}. ${ref.path} (${ref.schemaName}, def=${ref.defType}): ${ref.kind}#${ref.index}`
    );
  }
  h.push("");

  h.push(
    "#pragma once",
    "",
    "#include <array>",
    "#include <bitset>",
    "#include <cstddef>",
    "#include <cstdint>",
    "#include <map>",
    "#include <memory>",
    "#include <optional>",
    "#include <string>",
    "#include <string_view>",
    "#include <tuple>",
    "#include <type_traits>",
    "#include <variant>",
    "#include <vector>",
    "",
    `namespace ${opts.namespaceName} {`,
    "",
    "// Opaque canonical JSON text for open guest payloads (props, save data, emit payloads).",
    "// Keeps <nlohmann/json.hpp> out of internal headers; parsed only at boundary codecs and ScriptHost.",
    "struct OpaqueJson {",
    '    std::string raw = "null";',
    "    bool operator==(const OpaqueJson&) const = default;",
    '    bool isNull() const noexcept { return raw.empty() || raw == "null"; }',
    '    bool isEmptyObject() const noexcept { return raw.empty() || raw == "{}"; }',
    "};",
    "",
    "// Distinguishes an omitted optional key from an explicit JSON null.",
    "template <typename T>",
    "struct Nullable {",
    "    std::optional<T> value;",
    "    bool operator==(const Nullable&) const = default;",
    "};",
    ""
  );

  for (const s of walk.structs) {
    h.push(`struct ${s.name};`);
  }
  if (walk.structs.length > 0) h.push("");

  for (const e of walk.enums) {
    h.push(`enum class ${e.name} {`);
    for (const entry of e.entries) {
      h.push(`    ${entry.cppName},`);
    }
    h.push("};");
    h.push(`std::string_view toJsonString(${e.name} value) noexcept;`);
    h.push(`std::optional<${e.name}> fromJsonString_${e.name}(std::string_view value) noexcept;`);
    h.push("");
  }

  for (const item of walk.decls) {
    if (item.kind === "struct") {
      emitStructHeader(h, item.decl, walk.enums);
    } else {
      emitVariantHeader(h, item.decl);
    }
  }

  h.push(`}  // namespace ${opts.namespaceName}`, "");

  codecH.push(...banner);
  codecH.push(
    "#pragma once",
    "",
    `#include "${opts.headerFileName}"`,
    "#include <nlohmann/json.hpp>",
    "",
    `namespace ${opts.namespaceName} {`,
    "",
    "OpaqueJson fromJson_OpaqueJson(const nlohmann::json& val);",
    "nlohmann::json toJson(const OpaqueJson& val);",
    ""
  );
  const seenHeaderVariantSigs = new Set<string>();
  for (const item of walk.decls) {
    if (item.kind === "struct") {
      emitStructCodecHeader(codecH, item.decl);
    } else {
      const sig = variantSignatureOf(item.decl);
      const emitOverload = !seenHeaderVariantSigs.has(sig);
      seenHeaderVariantSigs.add(sig);
      emitVariantCodecHeader(codecH, item.decl, emitOverload);
    }
  }
  codecH.push("", `}  // namespace ${opts.namespaceName}`, "");

  cpp.push(...banner);
  cpp.push(`#include "${codecHeaderFileName}"`, "");
  cpp.push("#include <cctype>");
  cpp.push("#include <cmath>");
  cpp.push("#include <limits>");
  cpp.push("#include <stdexcept>", "");
  cpp.push(`namespace ${opts.namespaceName} {`, "");
  cpp.push(
    "OpaqueJson fromJson_OpaqueJson(const nlohmann::json& val) {",
    "    return OpaqueJson{val.dump()};",
    "}",
    "",
    "nlohmann::json toJson(const OpaqueJson& val) {",
    "    if (val.raw.empty()) { return nlohmann::json(nullptr); }",
    "    return nlohmann::json::parse(val.raw);",
    "}",
    "",
    "namespace detail {",
    "[[maybe_unused]] inline std::string trimString(std::string_view sv) {",
    "    size_t start = 0;",
    "    while (start < sv.size() && std::isspace(static_cast<unsigned char>(sv[start]))) ++start;",
    "    size_t end = sv.size();",
    "    while (end > start && std::isspace(static_cast<unsigned char>(sv[end - 1]))) --end;",
    "    return std::string(sv.substr(start, end - start));",
    "}",
    "[[maybe_unused]] inline int64_t toInt64(const nlohmann::json& v) {",
    "    if (v.is_number_unsigned()) {",
    "        const auto u = v.get<uint64_t>();",
    "        if (u > static_cast<uint64_t>(std::numeric_limits<int64_t>::max())) {",
    '            throw std::invalid_argument("JSON unsigned integer out of int64_t range");',
    "        }",
    "        return static_cast<int64_t>(u);",
    "    }",
    "    if (v.is_number_integer()) {",
    "        return v.get<int64_t>();",
    "    }",
    "    if (v.is_number_float()) {",
    "        const double d = v.get<double>();",
    "        if (!std::isfinite(d) || std::trunc(d) != d ||",
    "            d < -9007199254740992.0 || d > 9007199254740992.0) {",
    '            throw std::invalid_argument("JSON float is not a safe exact int64_t");',
    "        }",
    "        return static_cast<int64_t>(d);",
    "    }",
    '    throw std::invalid_argument("JSON value is not a valid int64_t");',
    "}",
    "template <typename EnumT, typename ParseFn>",
    "[[maybe_unused]] inline EnumT requireEnum(const nlohmann::json& v, ParseFn parseFn, const char* typeName) {",
    "    if (!v.is_string()) {",
    '        throw std::invalid_argument(std::string("Expected string for enum ") + typeName);',
    "    }",
    "    const auto& s = v.get_ref<const std::string&>();",
    "    if (const auto parsed = parseFn(s)) {",
    "        return *parsed;",
    "    }",
    '    throw std::invalid_argument(std::string("Invalid enum value for ") + typeName + ": " + s);',
    "}",
    "}  // namespace detail",
    ""
  );

  for (const e of walk.enums) {
    emitEnumSource(cpp, e);
  }
  const seenSourceVariantSigs = new Set<string>();
  for (const item of walk.decls) {
    if (item.kind === "struct") {
      emitStructSource(cpp, item.decl);
    } else {
      const sig = variantSignatureOf(item.decl);
      const emitOverload = !seenSourceVariantSigs.has(sig);
      seenSourceVariantSigs.add(sig);
      emitVariantSource(cpp, item.decl, structByName, emitOverload);
    }
  }

  cpp.push(`}  // namespace ${opts.namespaceName}`, "");

  const skippedRefinementsJson =
    JSON.stringify(
      {
        source: opts.sourceLabel,
        policy,
        count: walk.skippedRefinements.length,
        refinements: walk.skippedRefinements
      },
      null,
      2
    ) + "\n";

  return {
    header: h.join("\n"),
    codecHeader: codecH.join("\n"),
    source: cpp.join("\n"),
    reflectionHeader: emitReflectionHeader(walk, opts),
    skippedRefinementsJson
  };
}
