/**
 * Replicate schema parser.
 *
 * Parses Replicate's OpenAPI Input schema into NodeSpec objects
 * suitable for code generation.
 */

import type { ReplicateSchema } from "./schema-fetcher.js";
import type { EnumDef, FieldDef, NodeSpec } from "./types.js";

/** Inclusive numeric bounds parsed from a schema or its prose. */
type NumericBounds = { min?: number; max?: number };

type AnyRecord = Record<string, any>;

/** TypeScript type string plus the matching `@prop` type value. */
export type JsonTypeInfo = { tsType: string; propType: string };

/** Reference resolution context for an OpenAPI schema. */
interface RefContext {
  inputSchema: AnyRecord;
  outputSchema: AnyRecord;
  componentSchemas: AnyRecord;
}

export class SchemaParser {
  parse(schema: ReplicateSchema): NodeSpec {
    const enums: EnumDef[] = [];
    const ctx: RefContext = {
      inputSchema: (schema.inputSchema as AnyRecord | undefined) ?? {},
      outputSchema: (schema.outputSchema as AnyRecord | undefined) ?? {},
      componentSchemas: (schema.componentSchemas as AnyRecord | undefined) ?? {}
    };
    const resolvedInput = this._resolveSchema(ctx.inputSchema, ctx);
    const properties =
      (resolvedInput.properties as AnyRecord | undefined) ?? {};
    const required = (resolvedInput.required as string[] | undefined) ?? [];

    const inputFields = this._parseProperties(properties, required, enums, ctx);
    const className = this.generateClassName(schema.modelId);

    return {
      endpointId: `${schema.owner}/${schema.name}:${schema.version}`,
      className,
      docstring: schema.description || "",
      tags: [],
      useCases: [],
      inputFields,
      outputType: "str", // Default; overridden by config.returnType
      outputFields: [],
      enums
    };
  }

  private _isPlainObject(value: unknown): value is AnyRecord {
    return typeof value === "object" && value !== null && !Array.isArray(value);
  }

  private _isNullSchema(schema: AnyRecord): boolean {
    if (schema.type === "null") {
      return true;
    }
    if (Array.isArray(schema.type)) {
      const nonNull = schema.type.filter((t) => t !== "null");
      return schema.type.length > 0 && nonNull.length === 0;
    }
    return false;
  }

  private _decodePointerSegment(segment: string): string {
    const unescaped = segment.replace(/~1/g, "/").replace(/~0/g, "~");
    try {
      return decodeURIComponent(unescaped);
    } catch {
      return unescaped;
    }
  }

  private _lookupRef(ref: string, ctx: RefContext): AnyRecord | undefined {
    if (!ref.startsWith("#/")) {
      return undefined;
    }

    const parts = ref
      .slice(2)
      .split("/")
      .map((part) => this._decodePointerSegment(part));

    let current: unknown;
    let startIndex: number;

    if (
      parts[0] === "components" &&
      parts[1] === "schemas" &&
      parts.length >= 3
    ) {
      const schemaName = parts[2];
      current =
        ctx.componentSchemas[schemaName] ??
        (schemaName === "Input"
          ? ctx.inputSchema
          : schemaName === "Output"
            ? ctx.outputSchema
            : undefined);
      startIndex = 3;
    } else if (parts[0] === "$defs" || parts[0] === "definitions") {
      current = ctx.inputSchema[parts[0]];
      startIndex = 1;
    } else {
      return undefined;
    }

    for (let i = startIndex; i < parts.length; i++) {
      if (!this._isPlainObject(current)) {
        return undefined;
      }
      current = current[parts[i]];
    }

    return this._isPlainObject(current) ? current : undefined;
  }

  private _mergeSchemaObjects(base: AnyRecord, overlay: AnyRecord): AnyRecord {
    const merged: AnyRecord = { ...base };
    for (const [key, value] of Object.entries(overlay)) {
      if (value === undefined) {
        continue;
      }
      if (
        key === "properties" &&
        this._isPlainObject(merged.properties) &&
        this._isPlainObject(value)
      ) {
        merged.properties = { ...merged.properties, ...value };
      } else if (
        key === "required" &&
        Array.isArray(merged.required) &&
        Array.isArray(value)
      ) {
        merged.required = Array.from(
          new Set([...(merged.required as string[]), ...(value as string[])])
        );
      } else {
        merged[key] = value;
      }
    }
    return merged;
  }

  private _extractEnumOptions(schema: AnyRecord): unknown[] | undefined {
    if (Array.isArray(schema.enum)) {
      return schema.enum.filter((v) => v !== null && v !== undefined);
    }
    if ("const" in schema && schema.const !== null && schema.const !== undefined) {
      return [schema.const];
    }
    return undefined;
  }

  private _pickUnionVariant(variants: AnyRecord[]): AnyRecord {
    // If all non-null variants are enums/consts, combine their options.
    const optionLists = variants.map((v) => this._extractEnumOptions(v));
    if (optionLists.every((opts) => opts !== undefined && opts.length > 0)) {
      const seen = new Set<string>();
      const combined: unknown[] = [];
      for (const opts of optionLists) {
        for (const value of opts!) {
          const key = String(value);
          if (!seen.has(key)) {
            seen.add(key);
            combined.push(value);
          }
        }
      }
      const { const: _ignoredConst, ...firstWithoutConst } = variants[0];
      return { ...firstWithoutConst, enum: combined };
    }

    // Prefer a URI string variant over a plain untyped/string variant.
    const first = variants[0];
    const firstType = this._normalizeJsonType(first.type);
    if (firstType === "string" && first.format !== "uri") {
      const uriVariant = variants.find(
        (v) => this._normalizeJsonType(v.type) === "string" && v.format === "uri"
      );
      if (uriVariant) {
        return uriVariant;
      }
    }

    // Prefer number (float) over integer when a union permits both.
    if (
      firstType === "integer" &&
      variants.every((v) => {
        const t = this._normalizeJsonType(v.type);
        return t === "integer" || t === "number";
      })
    ) {
      const numberVariant = variants.find(
        (v) => this._normalizeJsonType(v.type) === "number"
      );
      if (numberVariant) {
        return numberVariant;
      }
    }

    return first;
  }

  private _resolveSchema(
    node: AnyRecord,
    ctx: RefContext,
    visited: Set<string> = new Set()
  ): AnyRecord {
    if (!this._isPlainObject(node)) {
      return {};
    }

    if (typeof node.$ref === "string") {
      const ref = node.$ref;
      const { $ref: _ignoredRef, ...siblings } = node;
      if (visited.has(ref)) {
        return siblings;
      }
      const target = this._lookupRef(ref, ctx);
      if (!target) {
        return this._resolveSchema(siblings, ctx, visited);
      }
      const nextVisited = new Set(visited);
      nextVisited.add(ref);
      const resolvedTarget = this._resolveSchema(target, ctx, nextVisited);
      const combined = this._mergeSchemaObjects(resolvedTarget, siblings);
      return this._resolveSchema(combined, ctx, nextVisited);
    }

    if (Array.isArray(node.allOf) && node.allOf.length > 0) {
      const { allOf, ...siblings } = node;
      let merged: AnyRecord = {};
      for (const sub of allOf as AnyRecord[]) {
        const resolvedSub = this._resolveSchema(sub, ctx, visited);
        merged = this._mergeSchemaObjects(merged, resolvedSub);
      }
      const combined = this._mergeSchemaObjects(merged, siblings);
      return this._resolveSchema(combined, ctx, visited);
    }

    const unionKey = Array.isArray(node.anyOf)
      ? "anyOf"
      : Array.isArray(node.oneOf)
        ? "oneOf"
        : null;

    if (unionKey && (node[unionKey] as unknown[]).length > 0) {
      const rawVariants = node[unionKey] as AnyRecord[];
      const siblings: AnyRecord = {};
      for (const [key, value] of Object.entries(node)) {
        if (key !== unionKey && value !== undefined) {
          siblings[key] = value;
        }
      }

      const resolvedVariants = rawVariants.map((variant) =>
        this._resolveSchema(variant, ctx, visited)
      );
      const nonNull = resolvedVariants.filter((v) => !this._isNullSchema(v));

      if (nonNull.length === 0) {
        return this._mergeSchemaObjects({ type: "null" }, siblings);
      }

      const chosen =
        nonNull.length === 1 ? nonNull[0] : this._pickUnionVariant(nonNull);
      return this._mergeSchemaObjects(chosen, siblings);
    }

    return node;
  }

  private _normalizeJsonType(typeVal: unknown): string | undefined {
    if (typeof typeVal === "string") {
      return typeVal;
    }
    if (Array.isArray(typeVal)) {
      const nonNull = typeVal.filter(
        (t): t is string => typeof t === "string" && t !== "null"
      );
      if (nonNull.length === 0) {
        return "null";
      }
      if (nonNull.length === 1) {
        return nonNull[0];
      }
      if (
        nonNull.includes("number") &&
        nonNull.every((t) => t === "number" || t === "integer")
      ) {
        return "number";
      }
      return nonNull[0];
    }
    return undefined;
  }

  private _parseProperties(
    properties: AnyRecord,
    required: string[],
    enums: EnumDef[],
    ctx: RefContext
  ): FieldDef[] {
    const fields: FieldDef[] = [];

    for (const [name, prop] of Object.entries(properties)) {
      const propObj = this._resolveSchema(prop as AnyRecord, ctx);

      const rawEnum = Array.isArray(propObj.enum)
        ? (propObj.enum as unknown[]).filter(
            (v) => v !== null && v !== undefined
          )
        : undefined;

      let enumRef: string | undefined;
      if (rawEnum && rawEnum.length > 0) {
        const enumName = this._generateEnumName(name);
        const enumDef: EnumDef = {
          name: enumName,
          values: rawEnum.map((v) => [this.toEnumKey(String(v)), String(v)]),
          description: (propObj.description as string | undefined) ?? ""
        };
        enums.push(enumDef);
        enumRef = enumName;
      }

      const { tsType, propType } = this._jsonTypeToTs(
        propObj,
        enumRef,
        name,
        ctx
      );

      const defaultVal = this._getDefaultValue(
        propObj,
        propType,
        required.includes(name)
      );
      const bounds = this._getBounds(propObj, propType);

      fields.push({
        name,
        tsType,
        propType,
        default: defaultVal,
        description: (propObj.description as string | undefined) ?? "",
        fieldType: "input",
        required: required.includes(name),
        enumRef,
        enumValues: enumRef ? rawEnum?.map(String) : undefined,
        ...(bounds.min !== undefined && { min: bounds.min }),
        ...(bounds.max !== undefined && { max: bounds.max })
      });
    }

    return fields;
  }

  private _numericValue(value: unknown): number | undefined {
    return typeof value === "number" && Number.isFinite(value)
      ? value
      : undefined;
  }

  private _schemaBound(prop: AnyRecord, keys: string[]): number | undefined {
    for (const key of keys) {
      const value = this._numericValue(prop[key]);
      if (value !== undefined) {
        return value;
      }
    }

    const variants = (prop.anyOf ?? prop.oneOf ?? prop.allOf) as
      | AnyRecord[]
      | undefined;
    if (variants) {
      for (const variant of variants) {
        const value = this._schemaBound(variant, keys);
        if (value !== undefined) {
          return value;
        }
      }
    }
    return undefined;
  }

  private _descriptionText(prop: AnyRecord): string {
    const parts: string[] = [];
    if (typeof prop.description === "string") {
      parts.push(prop.description);
    }
    const variants = (prop.anyOf ?? prop.oneOf ?? prop.allOf) as
      | AnyRecord[]
      | undefined;
    if (variants) {
      for (const variant of variants) {
        const text = this._descriptionText(variant);
        if (text) {
          parts.push(text);
        }
      }
    }
    return parts.join(" ");
  }

  private _descriptionBounds(prop: AnyRecord, propType: string): NumericBounds {
    const text = this._descriptionText(prop).replace(/\s+/g, " ");
    if (!text) {
      return {};
    }

    if (propType === "str") {
      const maxChars = text.match(
        /\bmax(?:imum)?\s+(\d+(?:\.\d+)?)\s+(?:characters|chars)\b/i
      );
      if (maxChars) {
        return { max: Number(maxChars[1]) };
      }
      return {};
    }

    if (propType !== "int" && propType !== "float") {
      return {};
    }

    const minMatch = text.match(/\bminimum\s*:?\s*(-?\d+(?:\.\d+)?)/i);
    const maxMatch = text.match(/\bmaximum\s*:?\s*(-?\d+(?:\.\d+)?)/i);
    if (minMatch || maxMatch) {
      const bounds: NumericBounds = {};
      if (minMatch) {
        bounds.min = Number(minMatch[1]);
      }
      if (maxMatch) {
        bounds.max = Number(maxMatch[1]);
      }
      return bounds;
    }

    const rangeMatch = text.match(
      /\brange\b[^.\n\r]{0,80}?(-?\d+(?:\.\d+)?)\s*(?:-|–|—|to|~|and)\s*(-?\d+(?:\.\d+)?)/i
    );
    if (rangeMatch) {
      return { min: Number(rangeMatch[1]), max: Number(rangeMatch[2]) };
    }

    const betweenMatch = text.match(
      /\bbetween\s+(-?\d+(?:\.\d+)?)\s*(?:-|–|—|to|~|and)\s*(-?\d+(?:\.\d+)?)/i
    );
    if (betweenMatch) {
      return { min: Number(betweenMatch[1]), max: Number(betweenMatch[2]) };
    }

    const bracketMatch = text.match(
      /\[\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\]/i
    );
    if (bracketMatch) {
      return { min: Number(bracketMatch[1]), max: Number(bracketMatch[2]) };
    }

    return {};
  }

  private _getBounds(prop: AnyRecord, propType: string): NumericBounds {
    if (propType === "enum") {
      return {};
    }

    const directMin = this._schemaBound(prop, ["minimum"]);
    const directMax = this._schemaBound(prop, ["maximum"]);
    const lengthMin = this._schemaBound(prop, ["minLength", "minItems"]);
    const lengthMax = this._schemaBound(prop, ["maxLength", "maxItems"]);
    const descriptionBounds = this._descriptionBounds(prop, propType);

    return {
      min: directMin ?? lengthMin ?? descriptionBounds.min,
      max: directMax ?? lengthMax ?? descriptionBounds.max
    };
  }

  private _jsonTypeToTs(
    prop: AnyRecord,
    enumRef: string | undefined,
    propName: string,
    ctx: RefContext
  ): JsonTypeInfo {
    if (enumRef) {
      return { tsType: "enum", propType: "enum" };
    }

    const resolved = this._resolveSchema(prop, ctx);
    const normalizedType = this._normalizeJsonType(resolved.type);
    const jsonType =
      normalizedType ??
      ("items" in resolved
        ? "array"
        : "properties" in resolved
          ? "object"
          : "string");
    const format = resolved.format as string | undefined;

    if (jsonType === "string") {
      // URI format fields are media inputs (image/video/audio)
      if (format === "uri") {
        // Infer media type from field name
        const lower = propName.toLowerCase();
        if (lower.includes("video")) {
          return { tsType: "video", propType: "video" };
        }
        if (
          lower.includes("audio") ||
          lower.includes("sound") ||
          lower.includes("music")
        ) {
          return { tsType: "audio", propType: "audio" };
        }
        // Default URI fields to image (most common in Replicate)
        return { tsType: "image", propType: "image" };
      }
      return { tsType: "string", propType: "str" };
    }

    if (jsonType === "integer") {
      return { tsType: "number", propType: "int" };
    }

    if (jsonType === "number") {
      return { tsType: "number", propType: "float" };
    }

    if (jsonType === "boolean") {
      return { tsType: "boolean", propType: "bool" };
    }

    if (jsonType === "array") {
      const items = (resolved.items as AnyRecord | undefined) ?? {};
      const inner = this._jsonTypeToTs(items, undefined, propName, ctx);
      return {
        tsType: `${inner.tsType}[]`,
        propType: `list[${inner.propType}]`
      };
    }

    if (jsonType === "object") {
      return { tsType: "object", propType: "dict[str, any]" };
    }

    return { tsType: "any", propType: "any" };
  }

  private _getDefaultValue(
    prop: AnyRecord,
    propType: string,
    required: boolean
  ): string | number | boolean | null | never[] {
    // Asset refs default to null
    if (propType === "image" || propType === "video" || propType === "audio") {
      return null;
    }

    if ("default" in prop) {
      const defaultVal = prop.default;
      if (
        typeof defaultVal === "string" ||
        typeof defaultVal === "boolean" ||
        typeof defaultVal === "number"
      ) {
        return defaultVal;
      }
      if (defaultVal === null) return null;
    }

    // Sensible defaults based on type
    if (propType === "str") return "";
    if (propType === "int") {
      const desc = (
        (prop.description as string | undefined) ?? ""
      ).toLowerCase();
      return desc.includes("seed") ? -1 : 0;
    }
    if (propType === "float") return 0.0;
    if (propType === "bool") return false;
    if (propType.startsWith("list")) return [];
    if (required) return "";

    return null;
  }

  /**
   * Generate a PascalCase class name from model ID.
   *
   * "stability-ai/sdxl" → "StabilityAiSdxl"
   * "black-forest-labs/flux-schnell" → "BlackForestLabsFluxSchnell"
   */
  generateClassName(modelId: string): string {
    const parts = modelId.split("/");
    const nameParts: string[] = [];

    for (const part of parts) {
      const cleaned = part.replace(/\./g, "");
      const words = cleaned.split("-");
      nameParts.push(
        ...words.map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      );
    }

    return nameParts.join("");
  }

  /**
   * Generate an enum class name from field name (PascalCase).
   */
  private _generateEnumName(fieldName: string): string {
    const words = fieldName.replace(/-/g, "_").split("_");
    return words.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join("");
  }

  /**
   * Convert a raw enum value to a sanitized UPPER_SNAKE_CASE key.
   *
   * - Replace `-`, `.`, space with `_`
   * - Prepend `_` if starts with digit
   * - Handle special characters (`:`, `+`, etc.)
   */
  toEnumKey(value: string): string {
    const strValue = String(value);

    // Handle ratios: "16:9" → "RATIO_16_9"
    if (/^\d+:\d+$/.test(strValue.trim())) {
      return `RATIO_${strValue.trim().replace(":", "_")}`.toUpperCase();
    }

    // Handle pure numeric: "5" → "VALUE_5"
    if (/^\d+$/.test(strValue.trim())) {
      return `VALUE_${strValue.trim()}`;
    }

    let v = strValue;

    // Replace special sequences
    v = v.replace(/\+\+/g, "_PLUS_PLUS_").replace(/\+/g, "_PLUS_");

    // Remove/replace special characters
    v = v
      .replace(/[()'"!?]/g, "")
      .replace(/&/g, "_AND_")
      .replace(/[:;#@$~^\\|=<>]/g, "_")
      .replace(/\{|\}|\[|\]/g, "")
      .replace(/,/g, "_");

    // Replace separators with underscores
    v = v.replace(/\//g, "__").replace(/[ \-.]/g, "_");

    // Convert to uppercase
    let result = v.toUpperCase();

    // Collapse multiple underscores and strip leading/trailing
    result = result.replace(/_+/g, "_").replace(/^_|_$/g, "");

    // Prepend _ if starts with digit
    if (result.length > 0 && /^\d/.test(result)) {
      result = `_${result}`;
    }

    // Final safety
    if (!result || /[^A-Za-z0-9_]/.test(result)) {
      result = result.replace(/[^A-Za-z0-9_]/g, "_");
      result = result.replace(/_+/g, "_").replace(/^_|_$/g, "");
      if (!result) result = "VALUE_UNKNOWN";
      if (/^\d/.test(result)) result = `_${result}`;
    }

    return result;
  }
}
