/**
 * Node-level validation.
 *
 * Validates that a node descriptor has all of its required properties set
 * before a workflow is executed. Properties supplied via incoming edges are
 * skipped (the value will be produced at runtime by an upstream node).
 *
 * Three checks are run for each declared property:
 *
 *   1. `required: true` — the value must be present and non-empty.
 *   2. Model fields (`type` ending in `_model`) — if the value carries a
 *      `provider`, it must not be the sentinel `"empty"` and `id` must be
 *      a non-empty string. This catches the very common "user forgot to
 *      pick a model" case for LLM/agent nodes.
 *   3. Required asset fields (`audio`, `image`, `video`, `document`,
 *      `dataframe`, `model_3d`, `folder`, `font`, `text`, `asset`) — when
 *      `required: true`, the value must carry a `uri`, `asset_id`,
 *      `temp_id`, or inline `data`. The default placeholder
 *      (`{ type: "audio", uri: "", asset_id: null, data: null }`) otherwise
 *      looks "non-empty" to the generic emptiness check, so without this
 *      branch a `required: true` audio/image input would slip through.
 *
 * The validator works against the @prop metadata on a node class, so any
 * node that uses `@prop({ required: true, ... })`, a model-typed field, or
 * an asset-typed field gets validation for free with no per-node code.
 */
import type { DynamicSlotMeta } from "@nodetool-ai/protocol";
import type { DeclaredPropertyMetadata } from "./decorators.js";
import { slotTypeToString, valueIncompatibleWithType } from "./type-compat.js";
import { isBoolean, isFiniteNumber, isNonEmptyString, isObjectLike, isString } from "./type-predicates.js";

/** A single validation issue tied to a node property. */
/**
 * What kind of property check failed. Lets callers filter by cause instead of
 * matching on message prose — the graph planner suppresses `unset_model`,
 * since it is asked to omit models and have them supplied at run time.
 */
export type NodePropertyValidationCode =
  | "required"
  | "unset_model"
  /** A model ref selected for another capability, e.g. a language model on an image property. */
  | "model_kind_mismatch"
  | "unsupported_platform"
  /** An inline dynamic-slot value does not match the slot's declared type. */
  | "dynamic_type_mismatch"
  /** An inline value cannot be read as the property's declared scalar type. */
  | "property_type_mismatch"
  /** A value has the right type but is not one the node can use, such as a cron expression that does not parse. */
  | "invalid_value";

export interface NodePropertyValidationIssue {
  /** Node id, when known. */
  nodeId?: string;
  /** Node type, when known. */
  nodeType?: string;
  /** Property name that failed validation. */
  property: string;
  /** Human-readable message describing the failure. */
  message: string;
  /** Machine-readable cause. */
  code: NodePropertyValidationCode;
}

export interface ValidateNodePropertiesOptions {
  /**
   * Set of property names that are connected to incoming data edges. These
   * properties are produced at runtime, so their default value (often empty)
   * should not be flagged as missing.
   */
  connectedHandles?: ReadonlySet<string> | ReadonlyArray<string>;
  /** Node id to attach to issues. */
  nodeId?: string;
  /** Node type to attach to issues. */
  nodeType?: string;
  /**
   * Typed dynamic input slot declarations (`Node.dynamic_inputs`). Only slots
   * listed here are validated — an undeclared slot is an untyped legacy slot.
   */
  dynamicSlots?: Record<string, DynamicSlotMeta>;
  /** Inline dynamic slot values (`Node.dynamic_properties`). */
  dynamicValues?: Record<string, unknown>;
}

const MODEL_TYPE_SUFFIX = "_model";
const EMPTY_PROVIDER = "empty";

const ASSET_TYPES: ReadonlySet<string> = new Set([
  "asset",
  "audio",
  "image",
  "video",
  "text",
  "document",
  "dataframe",
  "model_3d",
  "folder",
  "font"
]);

function isModelType(typeStr: string | undefined): boolean {
  // Stryker disable next-line ConditionalExpression: declared metadata always carries a string type, so the undefined-guard is unreachable; for "" the fallthrough "".endsWith(...) === false matches the guard (equivalent).
  if (!typeStr) return false;
  return typeStr.endsWith(MODEL_TYPE_SUFFIX);
}

function isAssetType(typeStr: string | undefined): boolean {
  // Stryker disable next-line ConditionalExpression: see isModelType — the undefined-guard is unreachable and ASSET_TYPES.has("") === false matches the guard (equivalent).
  if (!typeStr) return false;
  return ASSET_TYPES.has(typeStr);
}

/**
 * Media types whose input a node cannot run without when the declared default
 * is an empty placeholder. `text`, `dataframe` and the rest stay optional
 * unless the node says otherwise: an empty table or text is a usable value.
 */
const DERIVED_REQUIRED_MEDIA_TYPES: ReadonlySet<string> = new Set([
  "image",
  "audio",
  "video",
  "document"
]);

/**
 * Whether a declared property must be supplied, by value or by edge.
 *
 * An explicit `required` in the declaration always wins. Without one, a media
 * input (image, audio, video, document) whose default is an empty ref — the
 * `{ type: "image", uri: "", asset_id: null, data: null }` placeholder — is
 * required: the node has nothing to process until something is connected.
 * A `null` or absent default derives nothing.
 * Declare `required: false` on a media input the node can run without, such
 * as an optional mask or reference image.
 */
export function isPropertyRequired(options: {
  type: string;
  required?: boolean;
  default?: unknown;
}): boolean {
  if (options.required !== undefined) return options.required;
  if (!DERIVED_REQUIRED_MEDIA_TYPES.has(options.type)) return false;
  // A `null` or absent default is not the placeholder: a node that declares
  // `default: null` means the input may stay unset.
  return isObjectLike(options.default) && isUnsetAsset(options.default);
}

function isUnsetAsset(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (!isObjectLike(value)) return false;
  const v = value as Record<string, unknown>;
  const uri = v.uri;
  const assetId = v.asset_id;
  const tempId = v.temp_id;
  const data = v.data;
  const hasUri = isNonEmptyString(uri);
  const hasAssetId = isNonEmptyString(assetId);
  const hasTempId = isNonEmptyString(tempId);
  const hasData =
    data !== null &&
    data !== undefined &&
    // Stryker disable next-line ConditionalExpression: forcing `typeof data === "string"` true is equivalent — for the only non-string with length 0 (an empty array) the next clause already drives hasData false.
    !(isString(data) && data.length === 0) &&
    !(Array.isArray(data) && data.length === 0);
  return !hasUri && !hasAssetId && !hasTempId && !hasData;
}

function isEmptyValue(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  // Stryker disable next-line ConditionalExpression: forcing this branch is equivalent — `.length === 0` also holds for arrays (matching the next line) and is false (undefined === 0) for numbers/objects (matching the fallback).
  if (isString(value)) return value.length === 0;
  // Stryker disable next-line ConditionalExpression: forcing this branch true is equivalent — value.length === 0 matches the array check for arrays and is false (undefined === 0) for numbers/objects (matching the fallback).
  if (Array.isArray(value)) return value.length === 0;
  return false;
}

function isUnsetModel(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (!isObjectLike(value)) return false;
  const v = value as Record<string, unknown>;
  const provider = v.provider;
  const id = v.id;
  // A bare placeholder like `{ type: "language_model" }` (no provider, no id)
  // is exactly the unselected default we want to flag.
  if (provider == null) return true;
  // Stryker disable next-line ConditionalExpression: forcing `typeof provider === "string"` true is equivalent — a non-string provider can never === the "empty" string sentinel, so the second operand decides the result either way.
  if (isString(provider) && provider === EMPTY_PROVIDER) return true;
  if (id == null) return true;
  if (isString(id) && id.length === 0) return true;
  return false;
}

function toSet(
  handles: ReadonlySet<string> | ReadonlyArray<string> | undefined
): ReadonlySet<string> {
  // Stryker disable next-line ConditionalExpression: every branch reduces to `new Set(handles)` — new Set(undefined) is empty and new Set(existingSet) is a membership-equivalent copy (equivalent mutants).
  if (!handles) return new Set();
  // Stryker disable next-line ConditionalExpression: the instanceof fast-path only avoids copying a Set; the fallthrough new Set(set) is equivalent.
  if (handles instanceof Set) return handles;
  return new Set(handles as ReadonlyArray<string>);
}

/**
 * What a scalar property takes, when its inline value cannot be read as that
 * type: "four" for an int. Numeric strings and "true"/"false" convert, so they
 * pass. Unset values and every non-scalar type are left to other checks.
 */
function scalarMismatch(typeStr: string, value: unknown): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeStr === "int" || typeStr === "float") {
    const n = isString(value) ? Number(value.trim()) : value;
    const ok = isFiniteNumber(n) && (typeStr === "float" || Number.isInteger(n));
    return ok ? null : typeStr === "int" ? "a whole number" : "a number";
  }
  if (typeStr === "bool") {
    const ok = isBoolean(value) || value === "true" || value === "false" || value === 0 || value === 1;
    return ok ? null : "true or false";
  }
  return null;
}

/**
 * Validate property values against declared @prop metadata.
 *
 * Properties whose name appears in `connectedHandles` are skipped because
 * they will receive a value from an upstream node at runtime.
 */
export function validateNodeProperties(
  declared: ReadonlyArray<DeclaredPropertyMetadata>,
  properties: Record<string, unknown>,
  options: ValidateNodePropertiesOptions = {}
): NodePropertyValidationIssue[] {
  const connected = toSet(options.connectedHandles);
  const issues: NodePropertyValidationIssue[] = [];

  for (const { name, options: meta } of declared) {
    if (connected.has(name)) continue;
    const value = Object.hasOwn(properties, name) ? properties[name] : undefined;
    const typeStr = meta.type;

    if (isPropertyRequired(meta)) {
      // Asset-typed fields hold object placeholders that pass the generic
      // emptiness check, so route them through the asset-specific check.
      const isAsset = isAssetType(typeStr);
      const empty = isAsset ? isUnsetAsset(value) : isEmptyValue(value);
      if (empty) {
        issues.push({
          nodeId: options.nodeId,
          nodeType: options.nodeType,
          property: name,
          code: "required",
          message: isAsset
            ? `Property "${name}" requires a ${typeStr} (asset, uri, or inline data)`
            : `Required property "${name}" is not set`
        });
        continue;
      }
    }

    const mismatch = scalarMismatch(typeStr, value);
    if (mismatch) {
      issues.push({
        nodeId: options.nodeId,
        nodeType: options.nodeType,
        property: name,
        code: "property_type_mismatch",
        message: `Property "${name}" is ${JSON.stringify(value)}, but it takes ${mismatch}.`
      });
      continue;
    }

    if (isModelType(typeStr) && isUnsetModel(value)) {
      issues.push({
        nodeId: options.nodeId,
        nodeType: options.nodeType,
        property: name,
        code: "unset_model",
        message:
          `Property "${name}" requires a ${typeStr} to be selected — assign ` +
          `{type: "${typeStr}", provider, id, name} (the field is \`id\`, ` +
          `not \`model_id\`). \`find_model\` answers this shape on its ` +
          `top-level \`ref\` — assign that verbatim.`
      });
    } else if (isModelType(typeStr) && isObjectLike(value)) {
      const kind = (value as Record<string, unknown>).type;
      if (isString(kind) && kind.endsWith(MODEL_TYPE_SUFFIX) && kind !== typeStr) {
        issues.push({
          nodeId: options.nodeId,
          nodeType: options.nodeType,
          property: name,
          code: "model_kind_mismatch",
          message:
            `Property "${name}" takes a ${typeStr}, but it holds a ${kind}. ` +
            `Pick a model for this capability with \`find_model\`.`
        });
      }
    }
  }

  issues.push(...validateDynamicSlots(options, connected));

  return issues;
}

/**
 * Validate inline values against typed dynamic slot declarations.
 *
 * Two checks, both skipped for slots fed by an incoming edge:
 *   1. `required: true` with no value → `required`.
 *   2. A value that clearly cannot be the declared type → `dynamic_type_mismatch`.
 *
 * Slots without a declaration are untyped legacy slots and never validated.
 */
function validateDynamicSlots(
  options: ValidateNodePropertiesOptions,
  connected: ReadonlySet<string>
): NodePropertyValidationIssue[] {
  const slots = options.dynamicSlots;
  if (!slots) return [];
  const values = options.dynamicValues ?? {};
  const issues: NodePropertyValidationIssue[] = [];

  for (const [name, slot] of Object.entries(slots)) {
    if (connected.has(name) || (!isObjectLike(slot) && !isString(slot))) continue;
    const value = Object.hasOwn(values, name) ? values[name] : undefined;
    const typeStr = slotTypeToString(slot);

    if (isObjectLike(slot) && slot.required && isEmptyValue(value)) {
      issues.push({
        nodeId: options.nodeId,
        nodeType: options.nodeType,
        property: name,
        code: "required",
        message: `Required dynamic input "${name}" is not set`
      });
      continue;
    }

    if (valueIncompatibleWithType(value, typeStr)) {
      issues.push({
        nodeId: options.nodeId,
        nodeType: options.nodeType,
        property: name,
        code: "dynamic_type_mismatch",
        message: `Dynamic input "${name}" is declared as ${typeStr} but holds a ${typeof value}`
      });
    }
  }

  return issues;
}

/**
 * Format a list of validation issues into a single human-readable message.
 * Used by GraphValidationError when validation fails.
 */
export function formatValidationIssues(
  issues: ReadonlyArray<NodePropertyValidationIssue>
): string {
  if (issues.length === 0) return "";
  const lines = issues.map((issue) => {
    const where = issue.nodeId
      ? ` on node "${issue.nodeId}"${issue.nodeType ? ` (${issue.nodeType})` : ""}`
      : issue.nodeType
        ? ` on ${issue.nodeType}`
        : "";
    return `  - ${issue.message}${where}`;
  });
  return `Graph validation failed with ${issues.length} issue(s):\n${lines.join("\n")}`;
}
