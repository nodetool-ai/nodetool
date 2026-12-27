import { loadPackageAssetJson } from "@nodetool-ai/config";
import { applyContentCardBody, assetKindOf, BaseNode, classifyFields, coerceManifestScalar, defaultForPropType, isFiniteNumber, isRecord, propertyOf, registerDeclaredProperty } from "@nodetool-ai/node-sdk";
import type { NodeClass, NodeValue, PropOptions } from "@nodetool-ai/node-sdk";
import { PROVIDER_IDS } from "@nodetool-ai/protocol";
import { higgsfieldOutputUrls } from "@nodetool-ai/runtime";
import type { HiggsfieldStatus, ProcessingContext } from "@nodetool-ai/runtime";
import { resolveHiggsfieldMedia } from "./higgsfield-base.js";

export type HiggsfieldFieldType = "str" | "int" | "float" | "bool" | "enum" | "image" | "video" | "audio" | "list[image]" | "list[video]" | "list[audio]";
export interface HiggsfieldField { name: string; type: HiggsfieldFieldType; title?: string; description?: string; default?: unknown; values?: Array<string | number>; min?: number; max?: number; maxItems?: number; required?: boolean; }
export interface HiggsfieldManifestEntry { configVersion: number; modelId: string; className: string; moduleName: string; task: string; outputType: "image" | "video"; outputCardinality?: "single" | "many"; title: string; description: string; sourceUrl: string; schemaFixture: string; pollIntervalMs: number; timeoutSeconds: number; fields: HiggsfieldField[]; }
type Context = ProcessingContext & { storage?: { store?: (key: string, bytes: Uint8Array, mime?: string) => Promise<string> } };
type MediaOutput = { type: "image" | "video"; uri: string; data?: string };
type Output = { output: MediaOutput | MediaOutput[] };

function mime(type: "image" | "video" | "audio"): string { return type === "video" ? "video/mp4" : type === "audio" ? "audio/wav" : "image/png"; }
function outputMime(type: "image" | "video", input: Record<string, NodeValue>): string {
  return type === "video" && input.output_format === "mov" ? "video/quicktime" : mime(type);
}
function validateNumericRange(value: NodeValue, field: HiggsfieldField): void {
  if (!isFiniteNumber(value)) throw new Error(`${field.name} must be a finite number`);
  if (field.min !== undefined && value < field.min) throw new Error(`${field.name} must be at least ${field.min}`);
  if (field.max !== undefined && value > field.max) throw new Error(`${field.name} must be at most ${field.max}`);
}
function isEmptyMediaRef(value: NodeValue): boolean {
  if (!isRecord(value)) return false;
  return value.uri === "" && value.data === null && value.asset_id === null;
}

export function createHiggsfieldNodeClass(spec: HiggsfieldManifestEntry): NodeClass {
  const Node = class extends BaseNode {
    async process(context?: Context): Promise<Output> {
      if (!context) throw new Error(`${spec.title}: a processing context is required`);
      const input: Record<string, NodeValue> = {};
      for (const field of spec.fields) {
        const value = propertyOf(this, field.name);
        if (value === undefined || value === null || value === "" || isEmptyMediaRef(value) || (Array.isArray(value) && value.length === 0)) {
          if (field.required) throw new Error(`${spec.title}: ${field.name} is required`);
          continue;
        }
        if (field.type === "image" || field.type === "video" || field.type === "audio") {
          input[field.name] = await resolveHiggsfieldMedia(value, context, mime(field.type), context.signal);
        } else if (field.type === "list[image]" || field.type === "list[video]" || field.type === "list[audio]") {
          if (!Array.isArray(value)) throw new Error(`${spec.title}: ${field.name} must be a list`);
          if (field.maxItems !== undefined && value.length > field.maxItems) throw new Error(`${spec.title}: ${field.name} accepts at most ${field.maxItems} items`);
          input[field.name] = await Promise.all(value.map((item) => resolveHiggsfieldMedia(item, context, mime(field.type === "list[video]" ? "video" : field.type === "list[audio]" ? "audio" : "image"), context.signal)));
        } else {
          const normalized = coerceManifestScalar(value, field.type, field.values);
          if (field.type === "enum") {
            if (field.values && !field.values.some((allowed) => allowed === normalized)) {
              throw new Error(`${spec.title}: ${field.name} has an unsupported value`);
            }
          } else if (field.type === "int" || field.type === "float") {
            validateNumericRange(normalized, field);
          }
          input[field.name] = normalized;
        }
      }
      const call: Parameters<ProcessingContext["callProviderEndpoint"]>[0] = {
        provider: PROVIDER_IDS.HIGGSFIELD,
        capability: spec.outputType === "video" ? "text_to_video" : "text_to_image",
        model: spec.modelId,
        input
      };
      if (this.__node_id) call.nodeId = this.__node_id;
      if (context.signal) call.signal = context.signal;
      const result = await context.callProviderEndpoint(call);
      const mediaType = spec.outputType;
      const mediaMime = outputMime(mediaType, input);
      // SAFETY: HiggsfieldProvider.callEndpoint returns the completed status body it parsed against its schema.
      const urls = higgsfieldOutputUrls(result.output as HiggsfieldStatus);
      if (urls.length === 0) throw new Error(`${spec.title}: completed without a media output`);
      const outputs = await Promise.all(urls.map(async (url, index) => {
        const download: Parameters<ProcessingContext["downloadProviderMedia"]>[0] = { provider: PROVIDER_IDS.HIGGSFIELD, url };
        if (context.signal) download.signal = context.signal;
        const bytes = await context.downloadProviderMedia(download);
        if (context.storage?.store) {
          const uri = await context.storage.store(`higgsfield-${mediaType}-${result.requestId}-${index}`, bytes, mediaMime);
          return { type: mediaType, uri } satisfies MediaOutput;
        }
        return { type: mediaType, uri: "", data: Buffer.from(bytes).toString("base64") } satisfies MediaOutput;
      }));
      return { output: spec.outputCardinality === "many" ? outputs : outputs[0] };
    }
  };
  Object.defineProperties(Node, {
    name: { value: spec.className }, nodeType: { value: `higgsfield.${spec.moduleName}.${spec.className}` }, title: { value: spec.title }, description: { value: spec.description }, requiredSettings: { value: ["HIGGSFIELD_API_KEY_ID", "HIGGSFIELD_API_KEY_SECRET"] }, autoSaveAsset: { value: true }, metadataOutputTypes: { value: { output: spec.outputCardinality === "many" ? `list[${spec.outputType}]` : spec.outputType } }
  });
  applyContentCardBody(Node);
  const classification = classifyFields(spec.fields.map((field) => ({ name: field.name, propType: field.type })));
  Object.defineProperties(Node, { inlineFields: { value: classification.inlineFields }, inputFields: { value: classification.inputFields } });
  for (const field of spec.fields) {
    const options: PropOptions = { type: field.type, default: Object.prototype.hasOwnProperty.call(field, "default") ? field.default : defaultForPropType(field.type) };
    if (field.title) options.title = field.title;
    if (field.description) options.description = field.description;
    if (field.values) options.values = field.values;
    if (field.min !== undefined) options.min = field.min;
    if (field.max !== undefined) options.max = field.max;
    if (field.required) options.required = true;
    // Manifest fields say whether they are required. Without an explicit
    // `required: false`, node-sdk derives an empty media input as required.
    else if (assetKindOf(field.type) !== null) options.required = false;
    registerDeclaredProperty(Node, field.name, options);
  }
  // SAFETY: nodeType, title and description are the NodeClass statics, installed above with defineProperties, which TypeScript does not see on the class expression.
  return Node as NodeClass;
}

export function loadHiggsfieldNodesFromManifest(manifest: HiggsfieldManifestEntry[]): readonly NodeClass[] { return manifest.map(createHiggsfieldNodeClass); }
export function loadHiggsfieldManifest(): HiggsfieldManifestEntry[] { return loadPackageAssetJson<HiggsfieldManifestEntry[]>({ pkg: "@nodetool-ai/higgsfield-nodes", path: "higgsfield-manifest.json" }, import.meta.url); }
