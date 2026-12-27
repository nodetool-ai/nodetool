/**
 * Dynamic Replicate node class factory.
 *
 * Creates node classes from manifest data at runtime instead of codegen.
 * Each class extends BaseNode with the correct static metadata and
 * declared properties, backed by a generic process() that calls Replicate.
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
  manifestEnumIsNumeric,
  promptAssetOverridesFor,
  propertyOf,
  registerDeclaredProperty,
  retypeMediaUrlFields,
  unsetZeroBelowMin,
  urlStringAsAssetRef
} from "@nodetool-ai/node-sdk";
import type { NodeClass, NodeValue, PropOptions } from "@nodetool-ai/node-sdk";
import {
  REPLICATE_PROVIDER_ID,
  replicateCapabilityForOutputType,
  removeNulls,
  isRefSet,
  assetToUrl,
  outputToImageRef,
  outputToVideoRef,
  outputToAudioRef,
  outputToString
} from "./replicate-base.js";
import type {
  ReplicateInput,
  ReplicateMediaRef,
  ReplicateOutput
} from "./replicate-base.js";

// ---------------------------------------------------------------------------
// Manifest types — mirrors replicate-codegen types.ts NodeSpec
// ---------------------------------------------------------------------------

interface ReplicateFieldDef {
  name: string;
  apiParamName?: string;
  tsType: string;
  propType: string;
  default: unknown;
  description: string;
  fieldType: "input" | "output";
  required: boolean;
  enumRef?: string;
  enumValues?: string[];
  nestedAssetKey?: string;
  parentField?: string;
  min?: number;
  max?: number;
}

export interface ReplicateManifestEntry {
  endpointId: string;
  className: string;
  moduleName: string;
  docstring: string;
  tags: string[];
  useCases: string[];
  outputType: string;
  inputFields: ReplicateFieldDef[];
  outputFields: ReplicateFieldDef[];
  enums: Array<{ name: string; values: [string, string][] }>;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const EXCLUDED_FIELDS = new Set(["prompt_template"]);

// ---------------------------------------------------------------------------
// Field Classification
// ---------------------------------------------------------------------------

/**
 * Compute inlineFields and inputFields from a Replicate field list.
 * Delegates to the shared `classifyFields` rule in node-sdk after stripping
 * sub-fields and Replicate-specific `EXCLUDED_FIELDS`.
 */
function computeFieldClassification(fields: ReplicateFieldDef[]) {
  return classifyFields(
    fields
      .filter((f) => !f.parentField && !EXCLUDED_FIELDS.has(f.name))
      .map((f) => ({ name: f.name, propType: f.propType }))
  );
}

function promptAssetOverrides(
  instance: BaseNode,
  spec: ReplicateManifestEntry,
  context?: Parameters<BaseNode["process"]>[0]
): Promise<Record<string, NodeValue>> {
  return promptAssetOverridesFor(
    instance,
    spec.inputFields.filter((f) => !EXCLUDED_FIELDS.has(f.name)),
    isRefSet,
    context
  );
}

async function buildArgs(
  instance: BaseNode,
  spec: ReplicateManifestEntry,
  context: Parameters<BaseNode["process"]>[0]
): Promise<ReplicateInput> {
  const args: ReplicateInput = {};
  const overrides = await promptAssetOverrides(instance, spec, context);

  for (const field of spec.inputFields) {
    if (field.parentField) continue;
    if (EXCLUDED_FIELDS.has(field.name)) continue;

    // Image-gen nodes always produce a single output — force num_outputs to 1
    // regardless of any saved value, since the field is no longer exposed.
    if (field.name === "num_outputs") {
      const apiName = field.apiParamName ?? field.name;
      args[apiName] = 1;
      continue;
    }

    const kind = assetKindOf(field.propType);
    // SAFETY: both sources hold node property values, and NodeTool restricts
    // those to its own property types — the shapes `NodeValue` names.
    const raw = (field.name in overrides
      ? overrides[field.name]
      : propertyOf(instance, field.name)) as NodeValue;
    const value = urlStringAsAssetRef(raw, kind);
    const apiName = field.apiParamName ?? field.name;

    if (kind) {
      if (isListAssetPropType(field.propType)) {
        const refs = Array.isArray(value) ? value : [];
        const urls: string[] = [];
        for (const ref of refs) {
          if (isRefSet(ref)) {
            const url = await assetToUrl(ref, context);
            if (url) urls.push(url);
          }
        }
        if (urls.length) args[apiName] = urls;
      } else if (isRefSet(value)) {
        const url = await assetToUrl(value, context);
        if (url) args[apiName] = url;
      }
    } else {
      const coerced = unsetZeroBelowMin(
        coerceManifestScalar(value, field.propType, field.enumValues, "parsed"),
        field.min,
        field.default
      );
      // Codegen fills optional `seed` fields with `-1` as an unset sentinel.
      // Omit it when the model's schema forbids values below `field.min`
      // (e.g. `min: 0`), while preserving `-1` when allowed or unconstrained.
      args[apiName] =
        coerced === -1 &&
        field.default === -1 &&
        field.min !== undefined &&
        field.min > -1
          ? null
          : coerced;
    }
  }

  removeNulls(args);
  return args;
}

/** What a Replicate node's `process()` yields: one `output` slot. */
type ReplicateNodeOutputs = { output: ReplicateOutput | ReplicateMediaRef };

function mapOutput(
  spec: ReplicateManifestEntry,
  output: ReplicateOutput
): ReplicateNodeOutputs {
  switch (spec.outputType) {
    case "image":
      return { output: outputToImageRef(output) };
    case "video":
      return { output: outputToVideoRef(output) };
    case "audio":
      return { output: outputToAudioRef(output) };
    case "str":
      return { output: outputToString(output) };
    default:
      return { output };
  }
}

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

export function createReplicateNodeClass(
  manifestSpec: ReplicateManifestEntry
): NodeClass {
  const spec: ReplicateManifestEntry = {
    ...manifestSpec,
    inputFields: retypeMediaUrlFields(manifestSpec.inputFields)
  };
  const moduleId = spec.moduleName.replace(/-/g, ".");
  const nodeType = `replicate.${moduleId}.${spec.className}`;
  const title = classNameToTitle(spec.className);
  const descFirstLine = spec.docstring || `${spec.className} node`;
  const descSecondLine =
    spec.tags.length > 0 ? spec.tags.join(", ") : "replicate, ai";
  const description = `${descFirstLine}\n${descSecondLine}`;
  // Generative outputs — auto-save assets and auto-show result preview in UI
  const isGenerativeOutput = ["image", "video", "audio"].includes(
    spec.outputType
  );
  const specRef = spec;

  const capability = replicateCapabilityForOutputType(spec.outputType);

  const executePrediction = async (
    instance: BaseNode,
    context?: Parameters<BaseNode["process"]>[0]
  ): Promise<ReplicateOutput> => {
    if (!context) {
      throw new Error(`${nodeType} needs a processing context to call Replicate`);
    }
    const args = await buildArgs(instance, specRef, context);
    const { output } = await context.callProviderEndpoint({
      provider: REPLICATE_PROVIDER_ID,
      capability,
      model: specRef.endpointId,
      input: args,
      nodeId: instance.__node_id || nodeType
    });
    // SAFETY: the provider returns the prediction's decoded JSON output with
    // file URLs as strings, which is every branch `ReplicateOutput` names.
    return output as ReplicateOutput;
  };

  const ReplicateNodeClass = class extends BaseNode {
    async process(
      context?: Parameters<BaseNode["process"]>[0]
    ): Promise<ReplicateNodeOutputs> {
      const output = await executePrediction(this, context);
      return mapOutput(specRef, output);
    }
  };

  Object.defineProperty(ReplicateNodeClass, "name", {
    value: spec.className,
    configurable: true
  });
  Object.defineProperty(ReplicateNodeClass, "nodeType", {
    value: nodeType,
    configurable: true
  });
  Object.defineProperty(ReplicateNodeClass, "title", {
    value: title,
    configurable: true
  });
  Object.defineProperty(ReplicateNodeClass, "description", {
    value: description,
    configurable: true
  });
  Object.defineProperty(ReplicateNodeClass, "requiredSettings", {
    value: ["REPLICATE_API_TOKEN"],
    configurable: true
  });
  if (isGenerativeOutput) {
    Object.defineProperty(ReplicateNodeClass, "autoSaveAsset", {
      value: true,
      configurable: true
    });
  }
  Object.defineProperty(ReplicateNodeClass, "metadataOutputTypes", {
    value: { output: spec.outputType === "dict" ? "any" : spec.outputType },
    configurable: true
  });
  // Preview-forward body for anything the editor can display — the media
  // generators plus the text-output models (captioners, transcribers, LLMs).
  applyContentCardBody(ReplicateNodeClass);

  // Compute and set field classification
  const { inlineFields, inputFields } = computeFieldClassification(spec.inputFields);
  Object.defineProperty(ReplicateNodeClass, "inlineFields", {
    value: inlineFields,
    configurable: true
  });
  Object.defineProperty(ReplicateNodeClass, "inputFields", {
    value: inputFields,
    configurable: true
  });

  // Register declared properties. num_outputs is internal-only (pinned to 1)
  // and EXCLUDED_FIELDS are stripped from classification and args, so neither
  // is exposed in the UI.
  for (const field of spec.inputFields) {
    if (field.parentField) continue;
    if (field.name === "num_outputs") continue;
    if (EXCLUDED_FIELDS.has(field.name)) continue;

    // Numeric enums must register numeric options and a numeric default so the
    // value stays an integer end-to-end (UI selection + API arg). Otherwise the
    // numeric default never matches the string options and the API gets a string.
    const numericEnum =
      field.propType === "enum" &&
      manifestEnumIsNumeric(field.enumValues, "parsed");
    let defaultValue: unknown =
      field.default ?? defaultForPropType(field.propType);
    if (numericEnum) {
      defaultValue =
        defaultValue === "" || defaultValue == null
          ? Number(field.enumValues![0])
          : Number(defaultValue);
    }

    const propOptions: PropOptions = {
      type: field.propType,
      default: defaultValue
    };
    if (field.description) propOptions.description = field.description;
    if (field.enumValues?.length) {
      propOptions.values = numericEnum
        ? field.enumValues.map(Number)
        : field.enumValues;
    }
    if (field.min !== undefined) propOptions.min = field.min;
    if (field.max !== undefined) propOptions.max = field.max;
    // Manifest fields say whether they are required. Without an explicit
    // `required: false`, node-sdk derives an empty media input as required.
    if (assetKindOf(field.propType) !== null) propOptions.required = false;

    registerDeclaredProperty(ReplicateNodeClass, field.name, propOptions);
  }

  return ReplicateNodeClass;
}

export function loadReplicateNodesFromManifest(
  manifest: ReplicateManifestEntry[]
): NodeClass[] {
  return manifest.map(createReplicateNodeClass);
}
