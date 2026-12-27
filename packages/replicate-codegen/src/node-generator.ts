/**
 * Applies NodeConfig overrides (className/docstring/enum renames/field overrides)
 * onto a parsed NodeSpec so the manifest reflects per-model customisations.
 */

import type { FieldDef, NodeSpec, NodeConfig } from "./types.js";

const MEDIA_PROP_TYPES = new Set(["image", "video", "audio"]);

function tsTypeForPropType(propType: string): string {
  if (propType.startsWith("list[") && propType.endsWith("]")) {
    const inner = propType.slice(5, -1).trim();
    return `${tsTypeForPropType(inner)}[]`;
  }
  if (propType === "list") return "any[]";
  if (propType === "dict" || propType.startsWith("dict[")) return "object";

  switch (propType) {
    case "str":
      return "string";
    case "int":
    case "float":
      return "number";
    case "bool":
      return "boolean";
    case "image":
      return "image";
    case "video":
      return "video";
    case "audio":
      return "audio";
    case "enum":
      return "enum";
    default:
      return "any";
  }
}

function defaultForOverriddenPropType(
  propType: string,
  currentDefault: FieldDef["default"]
): FieldDef["default"] {
  if (MEDIA_PROP_TYPES.has(propType)) {
    return null;
  }
  if (propType === "list" || propType.startsWith("list[")) {
    return [];
  }
  if (propType === "dict" || propType.startsWith("dict[")) {
    return currentDefault !== null &&
      typeof currentDefault === "object" &&
      !Array.isArray(currentDefault)
      ? currentDefault
      : null;
  }
  if (propType === "str") {
    return typeof currentDefault === "string" || currentDefault === null
      ? currentDefault
      : "";
  }
  if (propType === "int") {
    return typeof currentDefault === "number" || currentDefault === null
      ? currentDefault
      : 0;
  }
  if (propType === "float") {
    return typeof currentDefault === "number" || currentDefault === null
      ? currentDefault
      : 0.0;
  }
  if (propType === "bool") {
    return typeof currentDefault === "boolean" || currentDefault === null
      ? currentDefault
      : false;
  }
  return currentDefault;
}

export function applyConfig(spec: NodeSpec, config: NodeConfig): NodeSpec {
  spec = {
    ...spec,
    inputFields: [...spec.inputFields],
    enums: [...spec.enums]
  };

  if (config.className !== undefined) spec.className = config.className;
  if (config.docstring !== undefined) spec.docstring = config.docstring;
  if (config.tags !== undefined) spec.tags = config.tags;
  if (config.useCases !== undefined) spec.useCases = config.useCases;
  if (config.returnType !== undefined) spec.outputType = config.returnType;

  const enumRenameMap: Record<string, string> = {};
  if (config.enumOverrides) {
    for (const enumDef of spec.enums) {
      if (config.enumOverrides[enumDef.name]) {
        const oldName = enumDef.name;
        enumDef.name = config.enumOverrides[oldName];
        enumRenameMap[oldName] = enumDef.name;
      }
    }
  }

  if (config.enumValueOverrides) {
    for (const enumDef of spec.enums) {
      const origName =
        Object.entries(enumRenameMap).find(([, v]) => v === enumDef.name)?.[0] ??
        enumDef.name;
      const valueMap =
        config.enumValueOverrides[enumDef.name] ??
        config.enumValueOverrides[origName];
      if (valueMap) {
        enumDef.values = enumDef.values.map(([key, val]) => [
          valueMap[key] ?? key,
          val
        ]);
      }
    }
  }

  if (Object.keys(enumRenameMap).length > 0) {
    spec.inputFields = spec.inputFields.map((f) => {
      if (f.enumRef && enumRenameMap[f.enumRef]) {
        return { ...f, enumRef: enumRenameMap[f.enumRef] };
      }
      return f;
    });
  }

  if (config.fieldOverrides) {
    spec.inputFields = spec.inputFields.map((f) => {
      const override = config.fieldOverrides![f.name];
      if (!override) return f;
      const merged = { ...f, ...override };
      if (override.propType !== undefined && override.propType !== f.propType) {
        if (override.tsType === undefined) {
          merged.tsType = tsTypeForPropType(override.propType);
        }
        if (!("default" in override)) {
          merged.default = defaultForOverriddenPropType(
            override.propType,
            f.default
          );
        }
        if (override.propType !== "enum" && f.propType === "enum") {
          if (!("enumRef" in override)) {
            delete merged.enumRef;
          }
          if (!("enumValues" in override)) {
            delete merged.enumValues;
          }
        }
      }
      if (override.enumRef) {
        const enumDef = spec.enums.find((e) => e.name === override.enumRef);
        if (enumDef) {
          merged.enumValues = enumDef.values.map(([, rawVal]) => rawVal);
        }
      }
      return merged;
    });
  }

  return spec;
}
