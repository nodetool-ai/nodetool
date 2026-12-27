/**
 * OpenAPI schema parser for extracting node information.
 *
 * This module parses OpenAPI schemas to extract input/output definitions,
 * enums, and other metadata needed for code generation.
 *
 * Ported from schema_parser.py (Python) to TypeScript.
 */

import type { EnumDef, FieldDef, NodeSpec } from "./types.js";

/** Inclusive numeric bounds parsed from a schema or its prose. */
type NumericBounds = { min?: number; max?: number };

type AnyRecord = Record<string, any>;

/** TypeScript type string plus the matching `@prop` type value. */
export type JsonTypeInfo = { tsType: string; propType: string };

export class SchemaParser {
  private _rootSchema: AnyRecord = {};

  parse(openapiSchema: AnyRecord): NodeSpec {
    this._rootSchema = openapiSchema;

    const endpointId = this._extractEndpointId(openapiSchema);
    const inputSchema = this._extractInputSchema(openapiSchema);
    const outputSchema = this._extractOutputSchema(openapiSchema);

    const enums: EnumDef[] = [];

    let inputFields = this._parseProperties(
      (inputSchema["properties"] as AnyRecord | undefined) ?? {},
      (inputSchema["required"] as string[] | undefined) ?? [],
      "input",
      enums
    );
    inputFields = this.normalizeAssetUrlFields(inputFields);
    inputFields = this.normalizeImageUrlsFields(inputFields);

    const outputFields = this._parseProperties(
      (outputSchema["properties"] as AnyRecord | undefined) ?? {},
      (outputSchema["required"] as string[] | undefined) ?? [],
      "output",
      enums
    );

    const outputType = this._determineOutputType(outputSchema, outputFields);
    const className = this.generateClassName(endpointId);

    return {
      endpointId,
      className,
      docstring: "",
      tags: [],
      useCases: [],
      inputFields,
      outputType,
      outputFields,
      enums
    };
  }

  private _extractEndpointId(schema: AnyRecord): string {
    try {
      const meta = schema["info"]?.["x-fal-metadata"];
      if (meta?.["endpointId"]) {
        return meta["endpointId"] as string;
      }
    } catch {
      // fall through
    }

    // Fallback: extract from paths
    const paths = (schema["paths"] as AnyRecord | undefined) ?? {};
    for (const path of Object.keys(paths)) {
      if (path.startsWith("/")) {
        return path.replace(/^\//, "");
      }
    }
    return "";
  }

  private _extractInputSchema(schema: AnyRecord): AnyRecord {
    const paths = (schema["paths"] as AnyRecord | undefined) ?? {};
    for (const methods of Object.values(paths)) {
      const post = (methods as AnyRecord)["post"];
      if (!post) continue;

      const requestBody = (post as AnyRecord)["requestBody"] ?? {};
      const content =
        ((requestBody as AnyRecord)["content"] as AnyRecord | undefined) ?? {};
      const appJson =
        (content["application/json"] as AnyRecord | undefined) ?? {};
      const inputSchemaRef = appJson["schema"] as AnyRecord | undefined;

      if (inputSchemaRef) {
        return this._resolveRef(schema, inputSchemaRef);
      }
    }
    return {};
  }

  private _extractOutputSchema(schema: AnyRecord): AnyRecord {
    const paths = (schema["paths"] as AnyRecord | undefined) ?? {};
    let candidateSchema: AnyRecord = {};

    for (const [path, methods] of Object.entries(paths)) {
      const get = (methods as AnyRecord)["get"];
      if (!get) continue;

      const responses = (get as AnyRecord)["responses"] ?? {};
      const response200 =
        (responses as AnyRecord)["200"] ??
        (responses as AnyRecord)[200] ??
        null;
      if (!response200) continue;

      const content =
        ((response200 as AnyRecord)["content"] as AnyRecord | undefined) ?? {};
      const appJson =
        (content["application/json"] as AnyRecord | undefined) ?? {};
      const outputSchemaRef = appJson["schema"] as AnyRecord | undefined;
      if (!outputSchemaRef) continue;

      const resolved = this._resolveRef(schema, outputSchemaRef);

      // Prefer the /requests/{request_id} path (actual result, not queue status)
      if (path.endsWith("/requests/{request_id}")) {
        return resolved;
      }

      // Otherwise save as candidate if it's not a queue status schema
      if (!this._isQueueStatusSchema(resolved)) {
        candidateSchema = resolved;
      }
    }

    return candidateSchema;
  }

  private _isQueueStatusSchema(schema: AnyRecord): boolean {
    const title = ((schema["title"] as string | undefined) ?? "").toLowerCase();
    if (title === "queuestatus") return true;
    const properties = (schema["properties"] as AnyRecord | undefined) ?? {};
    return "status" in properties && "request_id" in properties;
  }

  private _resolveRef(schema: AnyRecord, schemaObj: AnyRecord): AnyRecord {
    if (typeof schemaObj !== "object" || schemaObj === null) return {};

    if ("$ref" in schemaObj) {
      const refPath = schemaObj["$ref"] as string;
      if (refPath.startsWith("#/")) {
        const parts = refPath.replace(/^#\//, "").split("/");

        let current: unknown = schema;
        for (const part of parts) {
          current = (current as AnyRecord)?.[part] ?? {};
        }
        return this._resolveRef(schema, current as AnyRecord);
      }
    }

    // Handle allOf
    if ("allOf" in schemaObj) {
      const merged: AnyRecord = {
        type: "object",
        properties: {},
        required: []
      };
      for (const subSchema of schemaObj["allOf"] as AnyRecord[]) {
        const resolved = this._resolveRef(schema, subSchema);
        if (resolved["properties"]) {
          Object.assign(
            merged["properties"] as AnyRecord,
            resolved["properties"] as AnyRecord
          );
        }
        if (resolved["required"]) {
          (merged["required"] as string[]).push(
            ...(resolved["required"] as string[])
          );
        }
      }
      return merged;
    }

    return schemaObj;
  }

  private _parseProperties(
    properties: AnyRecord,
    required: string[],
    fieldType: "input" | "output",
    enums: EnumDef[]
  ): FieldDef[] {
    const fields: FieldDef[] = [];

    for (const [name, prop] of Object.entries(properties)) {
      const [nestedAssetKey, extraFields] = this._getNestedAssetInfo(
        prop as AnyRecord
      );

      if (nestedAssetKey) {
        // Determine asset type based on the nested key
        const assetKind = this._assetKindFromKey(nestedAssetKey);
        const tsType = assetKind ?? "string";
        const propType = assetKind ?? "str";

        const defaultVal = this._getDefaultValue(
          { type: "asset" },
          propType,
          required.includes(name)
        );

        fields.push({
          name,
          tsType,
          propType,
          default: defaultVal,
          description:
            ((prop as AnyRecord)["description"] as string | undefined) ?? "",
          fieldType,
          required: required.includes(name),
          enumRef: undefined,
          nestedAssetKey
        });

        // Add extra fields from the nested schema
        for (const extra of extraFields) {
          fields.push({
            name: extra.name,
            tsType: extra.tsType,
            propType: extra.propType,
            default: extra.default,
            description: extra.description,
            fieldType,
            required: false,
            enumRef: undefined,
            parentField: name
          });
        }
        continue;
      }

      // Array of pure single-asset wrapper structs (e.g. list[{image_url}]) →
      // collapse to list[image]/list[video]/list[audio] so the field renders as
      // a native asset list and accepts asset connections, instead of an opaque
      // list[Struct] in a raw-JSON editor. The `nestedAssetKey` hint tells the
      // runtime to wrap each uploaded URL back into { image_url: url } for the
      // API. Only pure wrappers (no extra fields) collapse — structs carrying
      // extra params keep their list[Struct] shape.
      const propAsRecord = prop as AnyRecord;
      if (propAsRecord["type"] === "array") {
        const items = (propAsRecord["items"] as AnyRecord | undefined) ?? {};
        if ("$ref" in items) {
          const [itemAssetKey, itemExtraFields] =
            this._getNestedAssetInfo(items);
          const itemAssetKind = itemAssetKey
            ? this._assetKindFromKey(itemAssetKey)
            : null;
          if (itemAssetKey && itemAssetKind && itemExtraFields.length === 0) {
            const listPropType = `list[${itemAssetKind}]`;
            const bounds = this._getBounds(propAsRecord, listPropType);
            fields.push({
              name,
              tsType: `${itemAssetKind}[]`,
              propType: listPropType,
              default: [],
              description:
                (propAsRecord["description"] as string | undefined) ?? "",
              fieldType,
              required: required.includes(name),
              enumRef: undefined,
              nestedAssetKey: itemAssetKey,
              ...(bounds.min !== undefined && { min: bounds.min }),
              ...(bounds.max !== undefined && { max: bounds.max })
            });
            continue;
          }
        }
      }

      // Check for enum — top-level, via $ref, or inside anyOf/oneOf variants
      let enumRef: string | undefined;
      const extractEnumValues = (
        schema: AnyRecord,
        seen: Set<AnyRecord> = new Set()
      ): string[] | undefined => {
        if (!schema || typeof schema !== "object") return undefined;
        const resolved =
          "$ref" in schema ? this._resolveRef(this._rootSchema, schema) : schema;
        if (!resolved || typeof resolved !== "object" || seen.has(resolved)) {
          return undefined;
        }
        seen.add(resolved);

        if ("enum" in resolved && Array.isArray(resolved["enum"])) {
          const valid = (resolved["enum"] as unknown[]).filter(
            (v): v is string => v !== null && v !== undefined
          );
          if (valid.length > 0) return valid;
        }
        // JSON Schema `const` is an enum of one, and FAL uses it where an
        // endpoint accepts a single value: `fal-ai/veo3.1/reference-to-video`
        // declares `duration: {const: "8s"}` where its image-to-video sibling
        // declares `enum: ["4s", "6s", "8s"]`. Read as no options at all, the
        // endpoint looked unconstrained and the app offered clip lengths FAL
        // does not sell there.
        if (
          "const" in resolved &&
          resolved["const"] !== null &&
          resolved["const"] !== undefined
        ) {
          return [resolved["const"] as string];
        }

        // Look for enum/const options inside anyOf/oneOf (common FAL pattern:
        // anyOf: [{$ref: "#/.../ImageSize"}, {type: "string", enum: [...]}])
        const variants = (resolved["anyOf"] ?? resolved["oneOf"]) as
          | AnyRecord[]
          | undefined;
        if (Array.isArray(variants)) {
          const collected: string[] = [];
          const seenValues = new Set<unknown>();
          for (const variant of variants) {
            const options = extractEnumValues(variant, seen);
            if (options) {
              for (const opt of options) {
                if (!seenValues.has(opt)) {
                  seenValues.add(opt);
                  collected.push(opt);
                }
              }
            }
          }
          if (collected.length > 0) return collected;
        }

        return undefined;
      };
      const enumValues = extractEnumValues(prop as AnyRecord);
      if (enumValues) {
        const enumName = this._generateEnumName(name);
        const enumDef: EnumDef = {
          name: enumName,
          values: enumValues.map((v) => [this.toEnumValue(v), v]),
          description:
            ((prop as AnyRecord)["description"] as string | undefined) ?? ""
        };
        enums.push(enumDef);
        enumRef = enumName;
      }

      const { tsType, propType } = this.jsonTypeToTs(
        prop as AnyRecord,
        enumRef,
        name
      );

      const defaultVal = this._getDefaultValue(
        prop as AnyRecord,
        propType,
        required.includes(name),
        enumRef
      );

      const propRec = prop as AnyRecord;
      const bounds = this._getBounds(propRec, propType);
      fields.push({
        name,
        tsType,
        propType,
        default: defaultVal,
        description: (propRec["description"] as string | undefined) ?? "",
        fieldType,
        required: required.includes(name),
        enumRef,
        enumValues: enumRef ? enumValues : undefined,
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

    const variants = (prop["anyOf"] ?? prop["oneOf"] ?? prop["allOf"]) as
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
    if (typeof prop["description"] === "string") {
      parts.push(prop["description"]);
    }
    const variants = (prop["anyOf"] ?? prop["oneOf"] ?? prop["allOf"]) as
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

  /**
   * Convert JSON schema type to TypeScript type info.
   *
   * Returns both:
   * - tsType: TypeScript type string ("string", "number", "boolean", "image", etc.)
   * - propType: @prop type value ("str", "float", "int", "bool", "image", etc.)
   */
  jsonTypeToTs(
    prop: AnyRecord,
    enumRef: string | undefined,
    propName: string = ""
  ): JsonTypeInfo {
    if (enumRef) {
      return { tsType: "enum", propType: "enum" };
    }

    const jsonType = (prop["type"] as string | undefined) ?? "string";

    if (jsonType === "string") {
      const nameLower = propName.toLowerCase();

      if (nameLower.endsWith("_url") || nameLower.endsWith("_urls")) {
        const descLower = (
          (prop["description"] as string | undefined) ?? ""
        ).toLowerCase();
        const titleLower = (
          (prop["title"] as string | undefined) ?? ""
        ).toLowerCase();

        if (
          nameLower.includes("image") ||
          descLower.includes("image") ||
          titleLower.includes("image")
        ) {
          return { tsType: "image", propType: "image" };
        } else if (
          nameLower.includes("video") ||
          descLower.includes("video") ||
          titleLower.includes("video")
        ) {
          return { tsType: "video", propType: "video" };
        } else if (
          nameLower.includes("audio") ||
          descLower.includes("audio") ||
          titleLower.includes("audio")
        ) {
          return { tsType: "audio", propType: "audio" };
        }
      } else if (nameLower === "image" || nameLower === "mask") {
        return { tsType: "image", propType: "image" };
      } else if (nameLower === "video") {
        return { tsType: "video", propType: "video" };
      } else if (nameLower === "audio") {
        return { tsType: "audio", propType: "audio" };
      }

      return { tsType: "string", propType: "str" };
    } else if (jsonType === "integer") {
      return { tsType: "number", propType: "int" };
    } else if (jsonType === "number") {
      return { tsType: "number", propType: "float" };
    } else if (jsonType === "boolean") {
      return { tsType: "boolean", propType: "bool" };
    } else if (jsonType === "array") {
      const items = (prop["items"] as AnyRecord | undefined) ?? {};

      // Handle $ref in array items (complex object types)
      if ("$ref" in items) {
        const refTypeName = this._resolveRefTypeName(items["$ref"] as string);
        if (refTypeName) {
          return {
            tsType: `${refTypeName}[]`,
            propType: `list[${refTypeName}]`
          };
        }
      }

      const inner = this.jsonTypeToTs(items, undefined, propName);
      return {
        tsType: `${inner.tsType}[]`,
        propType: `list[${inner.propType}]`
      };
    } else if (jsonType === "object") {
      return { tsType: "object", propType: "dict[str, any]" };
    }

    return { tsType: "any", propType: "any" };
  }

  private _assetKindFromKey(key: string): "image" | "video" | "audio" | null {
    const k = key.toLowerCase();
    if (k.includes("video")) return "video";
    if (k.includes("image")) return "image";
    if (k.includes("audio")) return "audio";
    return null;
  }

  private _resolveRefTypeName(refPath: string): string | null {
    if (!refPath.startsWith("#/")) return null;
    const parts = refPath.replace(/^#\//, "").split("/");

    let current: unknown = this._rootSchema;
    for (const part of parts) {
      current = (current as AnyRecord)?.[part];
      if (!current) return null;
    }
    return ((current as AnyRecord)?.["title"] as string | null) ?? null;
  }

  /**
   * Check if a property references a schema containing an asset URL field.
   *
   * Returns [nestedAssetKey, extraFields] where:
   * - nestedAssetKey: The key for the asset URL inside the nested object
   * - extraFields: List of additional field definitions from the nested schema
   */
  private _getNestedAssetInfo(prop: AnyRecord): [
    string | null,
    Array<{
      name: string;
      tsType: string;
      propType: string;
      default: unknown;
      description: string;
    }>
  ] {
    const resolved = this._resolveRef(this._rootSchema, prop);

    if (!resolved || !("properties" in resolved)) {
      return [null, []];
    }

    const properties = (resolved["properties"] as AnyRecord | undefined) ?? {};
    let nestedAssetKey: string | null = null;
    const extraFields: Array<{
      name: string;
      tsType: string;
      propType: string;
      default: unknown;
      description: string;
    }> = [];

    for (const [key, subProp] of Object.entries(properties)) {
      const keyLower = key.toLowerCase();
      if (
        nestedAssetKey === null &&
        keyLower.endsWith("_url") &&
        this._assetKindFromKey(key) !== null
      ) {
        nestedAssetKey = key;
      } else {
        // Collect non-asset fields (including non-media *_url and additional
        // media *_url sub-fields) to add as separate node fields
        const subType =
          ((subProp as AnyRecord)["type"] as string | undefined) ?? "string";
        let tsType: string;
        let propType: string;
        let defaultVal: unknown;

        if (subType === "integer") {
          tsType = "number";
          propType = "int";
          defaultVal = 0;
        } else if (subType === "number") {
          tsType = "number";
          propType = "float";
          defaultVal = 0.0;
        } else if (subType === "boolean") {
          tsType = "boolean";
          propType = "bool";
          defaultVal = false;
        } else {
          tsType = "string";
          propType = "str";
          defaultVal = "";
        }

        extraFields.push({
          name: key,
          tsType,
          propType,
          default: defaultVal,
          description:
            ((subProp as AnyRecord)["description"] as string | undefined) ?? ""
        });
      }
    }

    return [nestedAssetKey, extraFields];
  }

  private _getDefaultValue(
    prop: AnyRecord,
    propType: string,
    required: boolean,
    enumName?: string
  ): string | number | boolean | null | never[] {
    if (propType === "image") return null;
    if (propType === "video") return null;
    if (propType === "audio") return null;

    if ("default" in prop) {
      const defaultVal = prop["default"];
      if (typeof defaultVal === "string") {
        // Return raw string value — FAL API expects plain enum values like "none", not "Acceleration.NONE"
        return defaultVal;
      } else if (typeof defaultVal === "boolean") {
        return defaultVal;
      } else if (typeof defaultVal === "number") {
        return defaultVal;
      }
      if (defaultVal === null) return null;
    }

    if (propType === "str") return "";
    if (propType === "int") {
      const desc = (
        (prop["description"] as string | undefined) ?? ""
      ).toLowerCase();
      return desc.includes("seed") ? -1 : 0;
    }
    if (propType === "float") return 0.0;
    if (propType === "bool") return false;
    if (propType.startsWith("list")) return [];
    if (required) return "";

    return null;
  }

  private _determineOutputType(
    outputSchema: AnyRecord,
    _outputFields: FieldDef[]
  ): string {
    const properties =
      (outputSchema["properties"] as AnyRecord | undefined) ?? {};
    const keys = Object.keys(properties);

    // Single output patterns
    if (keys.length === 1) {
      const propName = keys[0].toLowerCase();
      if (propName.includes("video")) return "video";
      if (propName.includes("image")) return "image";
      if (propName.includes("audio")) return "audio";
      const propSchema = properties[keys[0]] as AnyRecord | undefined;
      if (propSchema?.["type"] === "string") return "str";
      // Single array field (e.g. { values: array }) → dict with one field
      if (propSchema?.["type"] === "array") return "dict";
    }

    // Check for 3D model output fields
    if ("model_glb" in properties || "model_mesh" in properties)
      return "model_3d";

    // Check if video is present (even with other properties)
    if ("video" in properties) return "video";

    // Check if images is present
    if ("images" in properties) return "image";

    // Check if audio is present
    if ("audio" in properties) return "audio";

    // Multiple outputs or dict
    if (keys.length > 1) return "dict";

    return "any";
  }

  /**
   * Generate a PascalCase class name from endpoint ID.
   *
   * The leading vendor segment is dropped (fal-ai, openai, openrouter, …).
   *
   * Examples:
   * - "fal-ai/flux/dev" → "FluxDev"
   * - "fal-ai/luma-dream-machine/image-to-video" → "LumaDreamMachineImageToVideo"
   * - "openai/gpt-image-2" → "GptImage2"
   */
  generateClassName(endpointId: string): string {
    let parts = endpointId.split("/");

    // Drop the vendor segment (fal-ai, openai, openrouter, perceptron, …).
    // FAL endpoint IDs always start with a vendor; including it in the
    // class name produces awkward duplicates like `OpenaiGptImage2`.
    if (parts.length > 1) {
      parts = parts.slice(1);
    }

    const nameParts: string[] = [];
    for (const part of parts) {
      // Replace dots with nothing (v5.6 -> v56)
      const cleaned = part.replace(/\./g, "");
      const words = cleaned.split("-");
      nameParts.push(
        ...words.map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      );
    }

    return nameParts.join("");
  }

  private _generateEnumName(fieldName: string): string {
    const words = fieldName.replace(/-/g, "_").split("_");
    return words.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join("");
  }

  /**
   * Convert a string value to a valid UPPER_SNAKE_CASE enum name.
   *
   * Examples:
   * - "16:9"       → "RATIO_16_9"
   * - "square_hd"  → "SQUARE_HD"
   * - "5"          → "VALUE_5"
   * - "3D Model"   → "MODEL_3D"
   * - "DPM++ 2M"   → "DPM_PLUS_PLUS_2M"
   */
  toEnumValue(value: unknown): string {
    const strValue = String(value);
    // Handle ratios early (before removing colons)
    if (/^\d+:\d+$/.test(strValue.trim())) {
      const replaced = strValue.trim().replace(":", "_");
      return `RATIO_${replaced}`.toUpperCase();
    }

    // Handle numeric values
    if (/^\d+$/.test(strValue.trim())) {
      return `VALUE_${strValue.trim()}`;
    }

    let v = strValue;

    // Replace ++ with _PLUS_PLUS_, + with _PLUS_
    v = v.replace(/\+\+/g, "_PLUS_PLUS_").replace(/\+/g, "_PLUS_");

    // Remove/replace special characters
    v = v
      .replace(/\(/g, "")
      .replace(/\)/g, "")
      .replace(/,/g, "_")
      .replace(/'/g, "")
      .replace(/\u2019/g, "") // right single quotation mark
      .replace(/"/g, "")
      .replace(/!/g, "")
      .replace(/\?/g, "")
      .replace(/&/g, "_AND_")
      .replace(/:/g, "_")
      .replace(/;/g, "_")
      .replace(/#/g, "_")
      .replace(/@/g, "_AT_")
      .replace(/\$/g, "_")
      .replace(/~/g, "_")
      .replace(/`/g, "")
      .replace(/\^/g, "_")
      .replace(/\{/g, "")
      .replace(/\}/g, "")
      .replace(/\[/g, "")
      .replace(/\]/g, "")
      .replace(/\\/g, "_")
      .replace(/\|/g, "_")
      .replace(/=/g, "_")
      .replace(/</g, "_")
      .replace(/>/g, "_");

    // Replace spaces, hyphens, slashes, dots with underscores
    // Use double underscore for slashes
    v = v
      .replace(/\//g, "__")
      .replace(/ /g, "_")
      .replace(/-/g, "_")
      .replace(/\./g, "_");

    // Convert to uppercase
    let result = v.toUpperCase();

    // Collapse multiple underscores and strip leading/trailing underscores
    result = result.replace(/_+/g, "_").replace(/^_|_$/g, "");

    // If starts with a digit, prefix appropriately
    if (result.length > 0 && /^\d/.test(result)) {
      // Try to handle "3D" → "MODEL_3D" pattern
      if (result.includes("D") && result.indexOf("D") < 3) {
        const parts = result.split("_");
        if (parts.length > 1) {
          // Move first part to end
          result = [...parts.slice(1), parts[0]].join("_");
        } else {
          result = `VALUE_${result}`;
        }
      } else {
        result = `VALUE_${result}`;
      }
    }

    // Final safety: ensure result is a valid identifier
    if (!result || /[^A-Za-z0-9_]/.test(result)) {
      result = result.replace(/[^A-Za-z0-9_]/g, "_");
      result = result.replace(/_+/g, "_").replace(/^_|_$/g, "");
      if (!result) result = "VALUE_UNKNOWN";
      if (/^\d/.test(result)) result = `VALUE_${result}`;
    }

    return result;
  }

  /** Map "image_url" / "video_url" / "audio_url" style fields to asset fields. */
  normalizeAssetUrlFields(fields: FieldDef[]): FieldDef[] {
    return fields.map((f) => {
      if (f.parentField) return f;
      const lower = f.name.toLowerCase();
      if (lower.endsWith("_url")) {
        if (lower.includes("image")) {
          // Rename image_url → image (store original as apiParamName)
          const shortName = f.name.replace(/_url$/i, "");
          return {
            ...f,
            name: shortName,
            apiParamName: f.name,
            tsType: "image",
            propType: "image"
          };
        } else if (lower.includes("video")) {
          const shortName = f.name.replace(/_url$/i, "");
          return {
            ...f,
            name: shortName,
            apiParamName: f.name,
            tsType: "video",
            propType: "video"
          };
        } else if (lower.includes("audio")) {
          const shortName = f.name.replace(/_url$/i, "");
          return {
            ...f,
            name: shortName,
            apiParamName: f.name,
            tsType: "audio",
            propType: "audio"
          };
        } else if (lower === "mask_url") {
          // mask_url → mask (FAL API still expects mask_url)
          return {
            ...f,
            name: "mask",
            apiParamName: f.name,
            tsType: "image",
            propType: "image"
          };
        }
      }
      return f;
    });
  }

  normalizeImageUrlsFields(fields: FieldDef[]): FieldDef[] {
    return fields.map((f) => {
      if (f.parentField) return f;
      const lower = f.name.toLowerCase();
      if (lower.endsWith("_urls") && lower.includes("image")) {
        const shortName = f.name.replace(/_urls$/i, "s");
        return {
          ...f,
          name: shortName,
          apiParamName: f.name,
          tsType: "image[]",
          propType: "list[image]"
        };
      }
      return f;
    });
  }
}
