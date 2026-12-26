/**
 * Parser for Python package metadata JSON.
 *
 * Converts the nodetool-replicate package_metadata JSON format into
 * NodeSpec objects suitable for code generation, without requiring
 * API access to Replicate.
 */

import type { EnumDef, FieldDef, NodeSpec } from "./types.js";
import { SchemaParser } from "./schema-parser.js";

type AnyRecord = Record<string, any>;

/** A JSON value read out of the package metadata. */
type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

/** A single node entry from the Python metadata JSON. */
export interface MetadataNodeEntry {
  title: string;
  description: string;
  namespace: string;
  node_type: string;
  properties: MetadataProperty[];
  outputs: MetadataOutput[];
  the_model_info?: AnyRecord;
}

export interface MetadataType {
  type: string;
  values?: string[];
  optional?: boolean;
  type_args?: Array<MetadataType | string>;
}

interface MetadataProperty {
  name: string;
  type: MetadataType;
  default: unknown;
  title: string;
  description: string;
  min?: number;
  max?: number;
}

interface MetadataOutput {
  type: MetadataType;
  name: string;
}

/** Top-level structure of the package metadata JSON. */
export interface PackageMetadata {
  name: string;
  description: string;
  version: string;
  nodes: MetadataNodeEntry[];
}

function splitTopLevelComma(input: string): [string, string] | null {
  let depth = 0;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch === "[") {
      depth++;
    } else if (ch === "]") {
      depth--;
    } else if (ch === "," && depth === 0) {
      return [input.slice(0, i).trim(), input.slice(i + 1).trim()];
    }
  }
  return null;
}

/**
 * Map Python metadata type descriptors to propType / tsType pairs.
 */
function mapType(typeMeta: MetadataType | string): {
  tsType: string;
  propType: string;
} {
  if (typeof typeMeta === "string") {
    const trimmed = typeMeta.trim();
    if (trimmed.startsWith("list[") && trimmed.endsWith("]")) {
      const inner = mapType(trimmed.slice(5, -1));
      return {
        tsType: `${inner.tsType}[]`,
        propType: `list[${inner.propType}]`
      };
    }
    if (trimmed.startsWith("dict[") && trimmed.endsWith("]")) {
      const parts = splitTopLevelComma(trimmed.slice(5, -1));
      if (parts) {
        const key = mapType(parts[0]);
        const val = mapType(parts[1]);
        return {
          tsType: "object",
          propType: `dict[${key.propType}, ${val.propType}]`
        };
      }
      return { tsType: "object", propType: "dict[str, any]" };
    }

    switch (trimmed) {
      case "str":
        return { tsType: "string", propType: "str" };
      case "int":
        return { tsType: "number", propType: "int" };
      case "float":
        return { tsType: "number", propType: "float" };
      case "bool":
        return { tsType: "boolean", propType: "bool" };
      case "image":
        return { tsType: "image", propType: "image" };
      case "video":
        return { tsType: "video", propType: "video" };
      case "audio":
        return { tsType: "audio", propType: "audio" };
      case "enum":
        return { tsType: "enum", propType: "enum" };
      case "list":
        return { tsType: "any[]", propType: "list[any]" };
      case "dict":
        return { tsType: "object", propType: "dict[str, any]" };
      default:
        return { tsType: "any", propType: "any" };
    }
  }

  const typeStr = typeMeta.type.trim();
  if (typeStr === "list") {
    const itemArg = typeMeta.type_args?.[0];
    const inner = itemArg
      ? mapType(itemArg)
      : { tsType: "any", propType: "any" };
    return {
      tsType: `${inner.tsType}[]`,
      propType: `list[${inner.propType}]`
    };
  }

  if (typeStr === "dict") {
    const keyArg = typeMeta.type_args?.[0];
    const valArg = typeMeta.type_args?.[1];
    const key = keyArg
      ? mapType(keyArg)
      : { tsType: "string", propType: "str" };
    const val = valArg ? mapType(valArg) : { tsType: "any", propType: "any" };
    return {
      tsType: "object",
      propType: `dict[${key.propType}, ${val.propType}]`
    };
  }

  return mapType(typeStr);
}

export class MetadataParser {
  private schemaParser = new SchemaParser();

  parseNode(entry: MetadataNodeEntry): NodeSpec {
    const enums: EnumDef[] = [];
    const inputFields = this._parseProperties(entry.properties, enums);

    // Derive className from node_type (last segment)
    const className = entry.node_type.split(".").pop()!;

    // Derive modelId from the_model_info
    const owner = entry.the_model_info?.owner as string | undefined;
    const name = entry.the_model_info?.name as string | undefined;
    const modelId = owner && name ? `${owner}/${name}` : "";

    // Determine output type from first output
    const firstOutputType = entry.outputs?.[0]?.type;
    const { propType: outputType } = firstOutputType
      ? mapType(firstOutputType)
      : { propType: "str" };

    return {
      endpointId: modelId, // Will be matched to config key
      className,
      docstring: entry.description || "",
      tags: [],
      useCases: [],
      inputFields,
      outputType,
      outputFields: [],
      enums
    };
  }

  /**
   * Parse all nodes from the metadata JSON, grouped by module name.
   *
   * Module name is derived from namespace by stripping the "replicate." prefix
   * and replacing dots with dashes: "replicate.image.generate" → "image-generate"
   */
  parseAll(metadata: PackageMetadata): Map<string, NodeSpec[]> {
    const modules = new Map<string, NodeSpec[]>();

    for (const entry of metadata.nodes) {
      const moduleName = this._namespaceToModuleName(entry.namespace);
      const spec = this.parseNode(entry);

      let specs = modules.get(moduleName);
      if (!specs) {
        specs = [];
        modules.set(moduleName, specs);
      }
      // Deduplicate by className within a module (Python metadata can have
      // duplicate entries for the same model, e.g. kandinsky-2.2)
      if (!specs.some((s) => s.className === spec.className)) {
        specs.push(spec);
      }
    }

    return modules;
  }

  /**
   * Convert namespace to module name.
   * "replicate.image.generate" → "image-generate"
   */
  private _namespaceToModuleName(namespace: string): string {
    const stripped = namespace.replace(/^replicate\./, "");
    return stripped.replace(/\./g, "-");
  }

  private _parseProperties(
    properties: MetadataProperty[],
    enums: EnumDef[]
  ): FieldDef[] {
    const fields: FieldDef[] = [];

    for (const prop of properties) {
      const typeStr = prop.type.type;

      let enumRef: string | undefined;
      let enumValues: string[] | undefined;

      if (typeStr === "enum" && prop.type.values) {
        const enumName = this._generateEnumName(prop.name);
        const rawValues = prop.type.values;
        const enumDef: EnumDef = {
          name: enumName,
          values: rawValues.map((v) => [
            this.schemaParser.toEnumKey(String(v)),
            String(v)
          ]),
          description: prop.description ?? ""
        };
        enums.push(enumDef);
        enumRef = enumName;
        enumValues = rawValues.map(String);
      }

      const { tsType, propType } = enumRef
        ? { tsType: "enum", propType: "enum" }
        : mapType(prop.type);

      // Determine default value
      const defaultVal = this._getDefault(
        prop.default,
        propType,
        prop.type.optional
      );

      fields.push({
        name: prop.name,
        tsType,
        propType,
        default: defaultVal,
        description: prop.description ?? "",
        fieldType: "input",
        required: !prop.type.optional,
        enumRef,
        enumValues,
        ...(prop.min !== undefined && { min: prop.min }),
        ...(prop.max !== undefined && { max: prop.max })
      });
    }

    return fields;
  }

  private _getDefault(
    rawDefault: unknown,
    propType: string,
    optional?: boolean
  ): JsonValue {
    // Asset refs always default to null
    if (propType === "image" || propType === "video" || propType === "audio") {
      return null;
    }

    // If the metadata provides an explicit default, use it (but handle object refs)
    if (rawDefault !== undefined && rawDefault !== null) {
      if (typeof rawDefault === "object" && !Array.isArray(rawDefault)) {
        // Preserve plain object defaults for dict fields; normalize asset ref objects to null
        if (propType === "dict" || propType.startsWith("dict[")) {
          return rawDefault as JsonValue;
        }
        return null;
      }
      // SAFETY: the metadata is JSON, and non-dict objects were just excluded,
      // so what is left is a primitive, an array, or a dict object.
      return rawDefault as JsonValue;
    }

    if (optional) return null;

    // Sensible defaults by type
    if (propType === "str") return "";
    if (propType === "int") return 0;
    if (propType === "float") return 0.0;
    if (propType === "bool") return false;
    if (propType === "list" || propType.startsWith("list[")) return [];

    return null;
  }

  /**
   * Generate PascalCase enum name from field name.
   */
  private _generateEnumName(fieldName: string): string {
    const words = fieldName.replace(/-/g, "_").split("_");
    return words.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join("");
  }
}
