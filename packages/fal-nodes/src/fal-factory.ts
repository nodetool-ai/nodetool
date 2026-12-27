/**
 * Dynamic FAL node class factory.
 *
 * Creates node classes from manifest data at runtime instead of codegen.
 * Each class extends BaseNode with the correct static metadata and
 * declared properties, backed by a generic process() that calls the FAL
 * endpoint through the processing context.
 */

import {
  applyContentCardBody,
  assetKindOf,
  BaseNode,
  classifyFields,
  classNameToTitle,
  coerceManifestScalar,
  defaultForPropType,
  isListAssetPropType,
  promptAssetOverridesFor,
  propertyOf,
  registerDeclaredProperty,
  retypeMediaUrlFields,
  unsetZeroBelowMin,
  urlStringAsAssetRef
} from "@nodetool-ai/node-sdk";
import type { NodeClass, NodeValue, PropOptions } from "@nodetool-ai/node-sdk";
import type { ProcessingContext } from "@nodetool-ai/runtime";
import {
  callFalEndpoint,
  falCapabilityForOutputType,
  falImageToRef,
  removeNulls,
  isRefSet,
  assetToFalUrl,
  imageToDataUrl
} from "./fal-base.js";
import type { FalImageResult } from "./fal-base.js";
import { reportFalCost } from "./fal-cost.js";
import { applyAccessoryArgs, isAccessoryPropType } from "./fal-accessories.js";

export interface FalManifestEntry {
  endpointId: string;
  className: string;
  moduleName: string;
  docstring: string;
  tags: string[];
  useCases: string[];
  outputType: string;
  outputFields: Array<{ name: string; propType: string }>;
  enums: Array<{ name: string; values: [string, string][] }>;
  inputFields: Array<{
    name: string;
    apiParamName?: string;
    propType: string;
    tsType: string;
    default: unknown;
    description: string;
    fieldType: string;
    required: boolean;
    enumValues?: Array<string | number>;
    nestedAssetKey?: string;
    parentField?: string;
    min?: number;
    max?: number;
  }>;
}

/** A value in a FAL endpoint's JSON response body. */
type FalResponseValue =
  | string
  | number
  | boolean
  | null
  | FalResponseValue[]
  | { [key: string]: FalResponseValue };

// ---------------------------------------------------------------------------
// Field Classification
// ---------------------------------------------------------------------------

/**
 * Compute inlineFields and inputFields from a FAL field list.
 * Delegates to the shared `classifyFields` rule in node-sdk after stripping
 * sub-fields and lowercasing FAL's mixed-case propType values.
 */
function computeFieldClassification(
  fields: Array<{
    name: string;
    propType: string;
    parentField?: string;
  }>
) {
  return classifyFields(
    fields
      .filter((f) => !f.parentField)
      .map((f) => ({ name: f.name, propType: f.propType.toLowerCase() }))
  );
}

function promptAssetOverrides(
  instance: BaseNode,
  spec: FalManifestEntry,
  context?: ProcessingContext
): Promise<Record<string, NodeValue>> {
  return promptAssetOverridesFor(instance, spec.inputFields, isRefSet, context);
}

function resolveFieldValue(
  instance: BaseNode,
  fieldName: string,
  apiParamName?: string,
  propType?: string
): NodeValue {
  const primary =
    fieldName in instance ? propertyOf(instance, fieldName) : undefined;
  const kind = propType ? assetKindOf(propType) : null;

  if (
    apiParamName &&
    apiParamName in instance &&
    propertyOf(instance, apiParamName) !== undefined &&
    (primary === undefined || (kind !== null && !isRefSet(primary)))
  ) {
    return propertyOf(instance, apiParamName);
  }
  if (primary !== undefined) {
    return urlStringAsAssetRef(primary, kind);
  }
  if (
    fieldName === "mask" &&
    propertyOf(instance, "mask_url") !== undefined &&
    (primary === undefined || (kind !== null && !isRefSet(primary)))
  ) {
    return propertyOf(instance, "mask_url");
  }
  return undefined;
}

function fieldLabel(field: { name: string }): string {
  if (field.name === "mask") return "Mask";
  return field.name;
}

/** Where an asset ref points, for an error message. Never inline data. */
function describeRef(ref: Record<string, unknown>): string {
  if (
    typeof ref.uri === "string" &&
    ref.uri !== "" &&
    !ref.uri.startsWith("data:")
  ) {
    return ref.uri.length > 200 ? `${ref.uri.slice(0, 200)}…` : ref.uri;
  }
  if (typeof ref.asset_id === "string" && ref.asset_id !== "") {
    return `asset ${ref.asset_id}`;
  }
  return "inline data";
}

function validateRequiredAssetArgs(
  instance: BaseNode,
  spec: FalManifestEntry,
  nodeTitle: string,
  overrides: Record<string, NodeValue> = {}
): void {
  for (const field of spec.inputFields) {
    if (field.parentField || !field.required) continue;
    const kind = assetKindOf(field.propType);
    if (!kind) continue;
    const value =
      field.name in overrides
        ? overrides[field.name]
        : resolveFieldValue(
            instance,
            field.name,
            field.apiParamName,
            field.propType
          );
    const suffix =
      field.name === "mask" ? " (it must match the image dimensions)" : "";
    // The node is reachable outside a graph — `run_node`, the single-node
    // harness, a CodeAct script — so the message names both ways to supply
    // the asset instead of assuming an incoming edge.
    const message =
      `${nodeTitle}: ${fieldLabel(field)} is not set — connect an input or ` +
      `set the property to ${kind === "video" ? "a" : "an"} ${kind} with a ` +
      `uri, asset_id, or inline data` +
      suffix;
    if (isListAssetPropType(field.propType)) {
      const list = value as Record<string, unknown>[] | undefined;
      if (!list?.some((ref) => isRefSet(ref))) {
        throw new Error(message);
      }
      continue;
    }
    if (!isRefSet(value)) {
      throw new Error(message);
    }
  }
}

const NUMERIC_STR_FIELD_RE =
  /^(?:seed|steps|width|height|scale|duration|strength|stability|temperature|top_k|top_p|accuracy|compression|creativity|denoise|detail|grain|halo|noise|realism|sharp|sharpen|softness|texture|context|fov_x|frames_per_second|seconds_total|num_speakers|num_frames_to_sample|measured_(?:i|lra|thresh|tp)|target_lufs)$|_(?:seconds|ms|fps|kbps|mm|count|limit|steps|scale|ratio|factor|strength|threshold|penalty|temperature|top_k|top_p|compression|detail|frames|samples|tokens|amount|offset|time|frame|row|index|length|colors|start|end|duration|lufs)$/i;

function isNumericStringField(field: {
  name: string;
  propType: string;
  default?: unknown;
  description?: string;
  min?: number;
  max?: number;
}): boolean {
  if (field.propType !== "str") return false;
  if (field.min === undefined && field.max === undefined) return false;
  if (typeof field.default === "number") return true;
  if (typeof field.default === "string" && field.default !== "") return false;
  if (
    field.description &&
    /\b(?:characters|chars)\b/i.test(field.description)
  ) {
    return false;
  }
  if (
    (field.min !== undefined &&
      (field.min < 0 || !Number.isInteger(field.min))) ||
    (field.max !== undefined &&
      (field.max < 0 || !Number.isInteger(field.max)))
  ) {
    return true;
  }
  return NUMERIC_STR_FIELD_RE.test(field.name);
}

/**
 * Some nullable numeric fields in the manifest are typed `str` by codegen
 * (ElevenLabs SFX `duration_seconds`: "Duration in seconds (0.5-22)"). Send
 * those as numbers, and treat blank or `0` below a positive `min` (the number
 * widget's empty state) as unset. Genuine string fields whose `min`/`max`
 * come from OpenAPI length bounds (`minLength`/`maxLength`) pass through as
 * strings unchanged.
 */
function numericStringField(
  value: NodeValue,
  field: {
    name: string;
    propType: string;
    default?: unknown;
    description?: string;
    min?: number;
    max?: number;
  }
): NodeValue {
  if (typeof value !== "string" || !isNumericStringField(field)) {
    return value;
  }
  const text = value.trim();
  if (text === "") return null;
  const n = Number(text);
  if (!Number.isFinite(n)) return value;
  return n === 0 && field.min !== undefined && field.min > 0 ? null : n;
}

async function buildArgs(
  instance: BaseNode,
  spec: FalManifestEntry,
  context?: ProcessingContext,
  resolvedOverrides?: Record<string, NodeValue>
): Promise<Record<string, unknown>> {
  const args: Record<string, unknown> = {};
  const overrides =
    resolvedOverrides ?? (await promptAssetOverrides(instance, spec, context));

  for (const field of spec.inputFields) {
    if (field.parentField) continue;

    // Keyframes, elements and shots carry media to upload and are shaped
    // together after the loop (applyAccessoryArgs).
    if (isAccessoryPropType(field.propType)) continue;

    // Image-gen nodes always produce a single output — force num_images to 1
    // regardless of any saved value, since the field is no longer exposed.
    if (field.name === "num_images") {
      const apiName = field.apiParamName ?? field.name;
      args[apiName] = 1;
      continue;
    }

    const value =
      field.name in overrides
        ? overrides[field.name]
        : resolveFieldValue(
            instance,
            field.name,
            field.apiParamName,
            field.propType
          );
    const apiName = field.apiParamName ?? field.name;
    const kind = assetKindOf(field.propType);

    if (kind) {
      if (isListAssetPropType(field.propType)) {
        const list = value as Record<string, unknown>[] | undefined;
        if (list?.length) {
          const urls: string[] = [];
          for (const ref of list) {
            if (isRefSet(ref)) {
              const u = await assetToFalUrl(ref, context);
              if (u) urls.push(u);
            }
          }
          if (urls.length) {
            // Asset-wrapper lists (e.g. list[ImageInput] collapsed to
            // list[image]) carry a nestedAssetKey; the API expects an array of
            // objects like [{ image_url: url }], not bare URL strings.
            args[apiName] = field.nestedAssetKey
              ? urls.map((u) => ({ [field.nestedAssetKey!]: u }))
              : urls;
          }
        }
      } else if (field.nestedAssetKey) {
        const ref = value as Record<string, unknown> | undefined;
        if (isRefSet(ref)) {
          const url = await assetToFalUrl(ref!, context);
          if (url) {
            const nested: Record<string, unknown> = {
              [field.nestedAssetKey]: url
            };
            const subFields = spec.inputFields.filter(
              (subField) => subField.parentField === field.name
            );
            for (const subField of subFields) {
              const subValue = propertyOf(instance, subField.name);
              nested[subField.name] = coerceManifestScalar(
                subValue,
                subField.propType,
                subField.enumValues
              );
            }
            args[apiName] = nested;
          }
        }
      } else {
        const ref = value as Record<string, unknown> | undefined;
        if (isRefSet(ref)) {
          const url =
            kind === "image"
              ? ((await imageToDataUrl(ref!, context)) ??
                (await assetToFalUrl(ref!, context)))
              : await assetToFalUrl(ref!, context);
          if (url) {
            args[apiName] = url;
          } else if (field.required) {
            // Sending the request without it buys a provider error about a
            // missing field instead of one about the file that could not be read.
            throw new Error(
              `${fieldLabel(field)} could not be read or uploaded to FAL ` +
                `(${describeRef(ref!)}), so ${spec.endpointId} was not called.`
            );
          }
        }
      }
    } else {
      args[apiName] = unsetZeroBelowMin(
        numericStringField(
          coerceManifestScalar(value, field.propType, field.enumValues),
          field
        ),
        field.min,
        field.default
      );
    }
  }

  await applyAccessoryArgs(
    spec.inputFields.filter((field) => !field.parentField),
    (name) => propertyOf(instance, name),
    args,
    (ref) => assetToFalUrl(ref, context)
  );

  removeNulls(args);
  return args;
}

function coerceAssetRef(
  value: FalResponseValue,
  propType: string
): FalResponseValue {
  if (!value || typeof value !== "object") return value;
  const obj = value as Record<string, FalResponseValue>;
  const kind = assetKindOf(propType);
  if (obj.url) {
    return {
      type: kind ?? propType,
      uri: obj.url,
      width: obj.width,
      height: obj.height
    };
  }
  return value;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * Pull a usable asset URL out of a FAL response value. FAL endpoints return the
 * asset variously as a File object (`{ url }`), a bare URL string, or an array
 * of either, so handle all three uniformly.
 */
function extractAssetUri(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    for (const item of value) {
      const u = extractAssetUri(item);
      if (u) return u;
    }
    return "";
  }
  const rec = asRecord(value);
  if (rec && typeof rec.url === "string") return rec.url;
  return "";
}

/**
 * Resolve the URL for a single-asset output. Checks well-known response keys
 * first (e.g. `video`, `video_url`), then falls back to whatever asset field
 * the endpoint's schema declared — covering endpoints that return `video_url`,
 * `audio_file`, etc. instead of the canonical singular key.
 */
function resolveAssetUri(
  spec: FalManifestEntry,
  res: Record<string, unknown>,
  preferredKeys: string[]
): string {
  for (const key of preferredKeys) {
    if (key in res) {
      const u = extractAssetUri(res[key]);
      if (u) return u;
    }
  }
  for (const f of spec.outputFields) {
    if (f.name in res) {
      const u = extractAssetUri(res[f.name]);
      if (u) return u;
    }
  }
  return "";
}

/**
 * The declared output fields a single-asset endpoint returns beside its
 * primary asset — BiRefNet's `mask_video` next to `video`, for one. The
 * primary lands on `output`; these keep their own names, so a caller that
 * asked for the mask finds it instead of a record that silently dropped it.
 * Asset-typed fields are coerced to refs, everything else is passed through.
 */
function secondaryOutputs(
  spec: FalManifestEntry,
  res: Record<string, unknown>,
  primaryKeys: readonly string[]
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const primary = new Set(primaryKeys);
  const first = spec.outputFields[0]?.name;
  for (const field of spec.outputFields) {
    if (primary.has(field.name) || field.name === first) continue;
    if (!(field.name in res)) continue;
    const value = res[field.name];
    if (value === null || value === undefined || value === "") continue;
    out[field.name] =
      assetKindOf(field.propType) !== null
        ? // SAFETY: `res` is the endpoint's JSON response body.
          coerceAssetRef(value as FalResponseValue, field.propType)
        : value;
  }
  return out;
}

function mapOutput(spec: FalManifestEntry, res: Record<string, unknown>) {
  switch (spec.outputType) {
    case "video": {
      const keys = ["video", "videos", "video_url", "video_file"];
      return {
        output: { type: "video", uri: resolveAssetUri(spec, res, keys) },
        ...secondaryOutputs(spec, res, keys)
      };
    }
    case "audio": {
      const keys = ["audio", "audios", "audio_url", "audio_file"];
      return {
        output: { type: "audio", uri: resolveAssetUri(spec, res, keys) },
        ...secondaryOutputs(spec, res, keys)
      };
    }
    case "model_3d": {
      const keys = ["model_glb", "model_mesh", "model", "model_url"];
      return {
        output: { type: "model_3d", uri: resolveAssetUri(spec, res, keys) },
        ...secondaryOutputs(spec, res, keys)
      };
    }
    case "str": {
      // The text lives under the endpoint's declared field name (e.g.
      // `results`, `voice_id`), which is not always `output`.
      const name = spec.outputFields[0]?.name;
      const value = name && name in res ? res[name] : res.output;
      return { output: value ?? "" };
    }
    default:
      if (spec.outputFields.length > 0) {
        const out: Record<string, unknown> = {};
        const fieldMap = new Map(
          spec.outputFields.map((f) => [f.name, f.propType])
        );
        for (const [key, value] of Object.entries(res)) {
          const propType = fieldMap.get(key);
          if (propType && assetKindOf(propType) !== null) {
            // SAFETY: `res` is the endpoint's JSON response body, so every
            // value in it is a JSON value.
            out[key] = coerceAssetRef(value as FalResponseValue, propType);
          } else {
            out[key] = value;
          }
        }
        return out;
      }
      return { output: res };
  }
}

export function createFalNodeClass(manifestSpec: FalManifestEntry): NodeClass {
  const spec: FalManifestEntry = {
    ...manifestSpec,
    inputFields: retypeMediaUrlFields(manifestSpec.inputFields)
  };
  const nodeType = `fal.${spec.moduleName}.${spec.className}`;
  const title = classNameToTitle(spec.className);
  const descFirstLine = spec.docstring || `${spec.className} node`;
  const descSecondLine =
    spec.tags.length > 0 ? spec.tags.join(", ") : "fal, ai";
  const description = `${descFirstLine}\n${descSecondLine}`;
  const isImageOutput = spec.outputType === "image";
  // Generative outputs — auto-save assets and auto-show result preview in UI
  const isGenerativeOutput = ["image", "video", "audio", "model_3d"].includes(
    spec.outputType
  );

  const endpointId = spec.endpointId;
  const specRef = spec;

  const FalNodeClass = class extends BaseNode {
    async process(
      context?: ProcessingContext
    ): Promise<Record<string, unknown>> {
      const overrides = await promptAssetOverrides(this, specRef, context);
      validateRequiredAssetArgs(this, specRef, title, overrides);
      const args = await buildArgs(this, specRef, context, overrides);
      const { data: res, requestId } = await callFalEndpoint(context, {
        endpoint: endpointId,
        args,
        nodeType,
        capability: falCapabilityForOutputType(specRef.outputType)
      });
      reportFalCost(context, nodeType, res, args, requestId);
      if (isImageOutput) {
        const images = res.images as
          | Array<{
              url: string;
              width?: number;
              height?: number;
              content_type?: string;
            }>
          | undefined;
        if (images?.length) {
          return { output: falImageToRef(images[0]) };
        }
        // Many endpoints return a single `image` object instead of an `images`
        // array; map it onto the canonical `output` slot too.
        const single = res.image;
        if (asRecord(single)?.url) {
          return { output: falImageToRef(single as FalImageResult) };
        }
        if (typeof single === "string" && single) {
          return { output: { type: "image", uri: single } };
        }
        return mapOutput(specRef, res);
      }
      return mapOutput(specRef, res);
    }
  };

  // Static properties
  Object.defineProperty(FalNodeClass, "name", {
    value: spec.className,
    configurable: true
  });
  Object.defineProperty(FalNodeClass, "nodeType", {
    value: nodeType,
    configurable: true
  });
  Object.defineProperty(FalNodeClass, "title", {
    value: title,
    configurable: true
  });
  Object.defineProperty(FalNodeClass, "description", {
    value: description,
    configurable: true
  });
  Object.defineProperty(FalNodeClass, "requiredSettings", {
    value: ["FAL_API_KEY"],
    configurable: true
  });
  if (isGenerativeOutput) {
    Object.defineProperty(FalNodeClass, "autoSaveAsset", {
      value: true,
      configurable: true
    });
  }

  if (isImageOutput) {
    Object.defineProperty(FalNodeClass, "metadataOutputTypes", {
      value: { output: "image" },
      configurable: true
    });
  } else if (spec.outputType === "audio") {
    Object.defineProperty(FalNodeClass, "metadataOutputTypes", {
      value: { output: "audio" },
      configurable: true
    });
  } else if (spec.outputType === "video") {
    Object.defineProperty(FalNodeClass, "metadataOutputTypes", {
      value: { output: "video" },
      configurable: true
    });
  } else if (spec.outputType === "model_3d") {
    Object.defineProperty(FalNodeClass, "metadataOutputTypes", {
      value: { output: "model_3d" },
      configurable: true
    });
  } else if (spec.outputType === "str") {
    Object.defineProperty(FalNodeClass, "outputTypes", {
      value: { output: "str" },
      configurable: true
    });
  } else if (spec.outputFields.length > 0) {
    const entries: Record<string, string> = {};
    const metaEntries: Record<string, string> = {};
    for (const f of spec.outputFields) {
      entries[f.name] = f.propType;
      const kind = assetKindOf(f.propType);
      if (kind) {
        metaEntries[f.name] = kind;
      }
    }
    if (Object.keys(metaEntries).length > 0) {
      Object.defineProperty(FalNodeClass, "metadataOutputTypes", {
        value: metaEntries,
        configurable: true
      });
    }
    Object.defineProperty(FalNodeClass, "outputTypes", {
      value: entries,
      configurable: true
    });
  } else {
    Object.defineProperty(FalNodeClass, "outputTypes", {
      value: { output: "dict" },
      configurable: true
    });
  }

  // Preview-forward body for anything the editor can display. Read off the
  // resolved outputs, not `spec.outputType` — endpoints that declare their
  // media through `outputFields` carry a bare "dict"/"any" there.
  applyContentCardBody(FalNodeClass);

  // Compute and set field classification
  const { inlineFields, inputFields } = computeFieldClassification(
    spec.inputFields
  );
  Object.defineProperty(FalNodeClass, "inlineFields", {
    value: inlineFields,
    configurable: true
  });
  Object.defineProperty(FalNodeClass, "inputFields", {
    value: inputFields,
    configurable: true
  });

  // Register declared properties (equivalent to @prop decorator).
  // num_images is internal-only (pinned to 1) and not exposed in the UI.
  for (const field of spec.inputFields) {
    if (field.parentField) continue;
    if (field.name === "num_images") continue;

    // Asset inputs need a proper AssetRef default object. Some manifest entries
    // carry `default: ""` for asset fields (notably inpaint `mask`s); an empty
    // string must not shadow the AssetRef default, so ignore non-object
    // manifest defaults for asset propTypes.
    const manifestDefault =
      assetKindOf(field.propType) !== null && typeof field.default !== "object"
        ? undefined
        : field.default;
    const propOptions: PropOptions = {
      type: field.propType,
      default: manifestDefault ?? defaultForPropType(field.propType)
    };
    // A required asset input left empty fails inside process() with no way to
    // see it coming. Declaring it required puts it in front of the static
    // validators (`validate_workflow`, the runner's pre-flight), which report
    // it before the run starts — and before an agent pays for the upstream
    // half of a graph. Only asset fields: the non-asset ones carry manifest
    // defaults that already satisfy the requirement.
    if (assetKindOf(field.propType) !== null) {
      // An optional asset input is declared `required: false`, or node-sdk
      // would derive its empty-ref default as required.
      propOptions.required = field.required === true;
    }
    if (field.description) propOptions.description = field.description;
    if (field.enumValues?.length) propOptions.values = field.enumValues;
    if (field.min !== undefined) propOptions.min = field.min;
    if (field.max !== undefined) propOptions.max = field.max;

    registerDeclaredProperty(FalNodeClass, field.name, propOptions);
  }

  return FalNodeClass;
}

export function loadFalNodesFromManifest(
  manifest: FalManifestEntry[]
): NodeClass[] {
  return manifest.map(createFalNodeClass);
}
