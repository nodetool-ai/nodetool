import { z } from "zod";
import {
  dynamicOutputTypeMetadata,
  outputCorrelationSchema
} from "./workflows.js";

// ── Input schemas ──────────────────────────────────────────────────

export const replicateStatusOutput = z.object({
  configured: z.boolean()
});

export const validateUsernameInput = z.object({
  username: z.string().min(3).max(32)
});

export const validateUsernameOutput = z.object({
  valid: z.boolean(),
  available: z.boolean()
});

export const dummyOutput = z.object({
  type: z.string(),
  uri: z.string(),
  asset_id: z.string().nullable(),
  data: z.unknown().nullable(),
  metadata: z.unknown().nullable()
});

// ── Node metadata ──────────────────────────────────────────────────
// Mirrors `NodeMetadata` in api-types.ts. Inner shapes (Property,
// OutputSlot, UnifiedModel, ModelPack) carry many nested `unknown`
// fields, so we accept a passthrough record on the wire and trust the
// registry to produce well-formed output.

export const nodeMetadataSchema = z
  .object({
    node_type: z.string(),
    title: z.string(),
    description: z.string(),
    namespace: z.string()
  })
  .passthrough();
export type NodeMetadataSchema = z.infer<typeof nodeMetadataSchema>;

// Full node metadata shape mirroring `NodeMetadata` in api-types.ts for typed
// consumers (such as C++ codegen) while preserving unknown transport keys.
export const propertySchema = z
  .object({
    name: z.string(),
    type: dynamicOutputTypeMetadata,
    default: z.unknown().optional(),
    title: z.string().nullable().optional(),
    description: z.string().nullable().optional(),
    min: z.number().nullable().optional(),
    max: z.number().nullable().optional(),
    values: z
      .array(z.union([z.string(), z.number()]))
      .nullable()
      .optional(),
    json_schema_extra: z.record(z.string(), z.unknown()).nullable().optional(),
    required: z.boolean().optional()
  })
  .passthrough();

export const outputSlotSchema = z
  .object({
    type: dynamicOutputTypeMetadata,
    name: z.string(),
    stream: z.boolean().optional()
  })
  .passthrough();

export const falUnitPricingSchema = z
  .object({
    endpoint_id: z.string(),
    unit_price: z.number(),
    billing_unit: z.string(),
    currency: z.string()
  })
  .passthrough();

export const modelArtifactRefSchema = z
  .object({
    source: z.literal("huggingface"),
    repo_id: z.string(),
    revision: z.string().nullable().optional(),
    path: z.string().nullable().optional(),
    allow_patterns: z.array(z.string()).nullable().optional(),
    model_type: z.string().nullable().optional()
  })
  .passthrough();

export const modelAdapterInfoSchema = z
  .object({
    state: z.enum(["installed", "missing_dependency", "unknown"]),
    reason_code: z.string().nullable().optional(),
    reason: z.string().nullable().optional(),
    artifact_ref: modelArtifactRefSchema.nullable().optional(),
    extra_artifact_refs: z.array(modelArtifactRefSchema).nullable().optional(),
    files_present: z.boolean().nullable().optional()
  })
  .passthrough();

export const modelExecutionAvailabilitySchema = z
  .object({
    kind: z.enum(["local", "server", "api", "unavailable"]),
    state: z.enum(["ready", "download_required", "unavailable"]),
    label: z.enum(["Local", "Server", "API", "Unavailable"]),
    reason: z.string().nullable().optional(),
    execution_site: z.enum(["nodetool_host", "provider"]).nullable().optional(),
    runtime_name: z.string().nullable().optional()
  })
  .passthrough();

export const unifiedModelSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    provider: z.string().nullable().optional(),
    type: z.string().nullable().optional(),
    repo_id: z.string().nullable().optional(),
    path: z.string().nullable().optional(),
    artifact_family: z.string().nullable().optional(),
    artifact_component: z.string().nullable().optional(),
    artifact_confidence: z.number().nullable().optional(),
    artifact_evidence: z.array(z.string()).nullable().optional(),
    cache_path: z.string().nullable().optional(),
    allow_patterns: z.array(z.string()).nullable().optional(),
    ignore_patterns: z.array(z.string()).nullable().optional(),
    description: z.string().nullable().optional(),
    readme: z.string().nullable().optional(),
    downloaded: z.boolean().nullable().optional(),
    size_on_disk: z.number().nullable().optional(),
    pipeline_tag: z.string().nullable().optional(),
    tags: z.array(z.string()).nullable().optional(),
    has_model_index: z.boolean().nullable().optional(),
    downloads: z.number().nullable().optional(),
    likes: z.number().nullable().optional(),
    supported_tasks: z.array(z.string()).nullable().optional(),
    trending_score: z.number().nullable().optional(),
    image: z.string().nullable().optional(),
    supports_tools: z.boolean().nullable().optional(),
    voices: z.array(z.string()).nullable().optional(),
    capabilities: z.array(z.string()).nullable().optional(),
    languages: z.array(z.string()).nullable().optional(),
    sample_rate: z.number().nullable().optional(),
    requires_reference_text: z.boolean().nullable().optional(),
    adapter: modelAdapterInfoSchema.nullable().optional(),
    execution: modelExecutionAvailabilitySchema.nullable().optional(),
    durations: z.array(z.number()).nullable().optional(),
    resolutions: z.array(z.string()).nullable().optional(),
    aspect_ratios: z.array(z.string()).nullable().optional()
  })
  .passthrough();

export const modelPackSchema = z
  .object({
    id: z.string().optional(),
    name: z.string().optional(),
    title: z.string().optional(),
    description: z.string().optional(),
    category: z.string().optional(),
    tags: z.array(z.string()).optional(),
    models: z.array(unifiedModelSchema),
    total_size: z.number().nullable().optional()
  })
  .passthrough();

export const inputModeSchema = z.enum(["buffered", "stream", "controlled"]);
export const nodeEffectSchema = z.enum(["pure", "read", "write", "external"]);
export const nodePlatformSchema = z.enum(["node", "workers", "edge", "browser"]);
export const audioSinkSchema = z.enum(["live", "render"]);

export const fullNodeMetadataSchema = z
  .object({
    audio_sink: audioSinkSchema.optional(),
    title: z.string(),
    description: z.string(),
    namespace: z.string(),
    node_type: z.string(),
    layout: z.string().optional(),
    body: z.string().optional(),
    properties: z.array(propertySchema).optional(),
    outputs: z.array(outputSlotSchema).optional(),
    primary_output: z.string().optional(),
    auto_save_asset: z.boolean().optional(),
    recommended_models: z.array(unifiedModelSchema).optional(),
    inline_fields: z.array(z.string()).optional(),
    input_fields: z.array(z.string()).optional(),
    required_settings: z.array(z.string()).optional(),
    supports_dynamic_inputs: z.boolean().optional(),
    is_streaming_output: z.boolean().optional(),
    input_mode: inputModeSchema.optional(),
    output_correlation: z.record(z.string(), outputCorrelationSchema).optional(),
    supports_dynamic_outputs: z.boolean().optional(),
    allowed_dynamic_slot_types: z.array(dynamicOutputTypeMetadata).optional(),
    cache_ttl: z.union([z.number(), z.literal("forever")]).optional(),
    effect: nodeEffectSchema.optional(),
    retry_safe: z.boolean().optional(),
    append_static_inputs: z.array(z.string()).optional(),
    model_packs: z.array(modelPackSchema).optional(),
    fal_unit_pricing: falUnitPricingSchema.nullable().optional(),
    deprecated: z.boolean().optional(),
    hidden: z.boolean().optional(),
    replaced_by: z.string().optional(),
    platforms: z.array(nodePlatformSchema).optional()
  })
  .passthrough();
export type FullNodeMetadataSchema = z.infer<typeof fullNodeMetadataSchema>;

// Slim summary returned when `fields=summary` (the default).
export const nodeMetadataSummary = z.object({
  node_type: z.string(),
  title: z.string(),
  description: z.string(),
  namespace: z.string()
});
export type NodeMetadataSummary = z.infer<typeof nodeMetadataSummary>;

// ── list (GET /api/nodes/metadata, no node_type) ─────────────────
export const listInput = z.object({
  namespace: z.string().optional(),
  query: z.string().optional(),
  fields: z.enum(["summary", "full"]).default("summary"),
  limit: z.number().int().min(1).max(10000).optional()
});
export type ListInput = z.infer<typeof listInput>;

// Output is a union of summary[] or full[] depending on `fields`.
// Both shapes use the same `nodes` envelope so clients can switch on
// the fields they care about.
export const listOutput = z.object({
  nodes: z.array(nodeMetadataSchema)
});
export type ListOutput = z.infer<typeof listOutput>;

// ── get (GET /api/nodes/metadata?node_type=…) ────────────────────
export const getInput = z.object({
  node_type: z.string().min(1)
});
export type GetInput = z.infer<typeof getInput>;

export const getOutput = nodeMetadataSchema;
export type GetOutput = z.infer<typeof getOutput>;

export const sdkNodeTypeInventoryInput = z.object({
  cursor: z.number().int().min(0).default(0),
  limit: z.number().int().min(1).max(100).default(100)
});
export type SdkNodeTypeInventoryInput = z.infer<
  typeof sdkNodeTypeInventoryInput
>;

const nodeMetadataSource = z.enum([
  "typescript",
  "python-package",
  "python-bridge",
  "loaded-metadata",
  "catalog"
]);

const sourceCounts = z.partialRecord(
  nodeMetadataSource,
  z.number().int().min(0)
);

export const sdkNodeTypeInventoryOutput = z.object({
  version: z.literal(1),
  registry_revision: z.number().int().min(0),
  registry_ready: z.literal(true),
  python_bridge_ready: z.boolean(),
  node_count: z.number().int().min(0),
  type_count: z.number().int().min(0),
  provenance_counts: sourceCounts,
  cursor: z.number().int().min(0),
  next_cursor: z.number().int().min(0).nullable(),
  types: z
    .array(
      z.object({
        signature: z.string(),
        type: z.string(),
        type_name: z.string().nullable(),
        optional: z.boolean(),
        type_args: z.array(z.string()).max(8),
        values: z.array(z.union([z.string(), z.number()])).max(64),
        values_truncated: z.boolean(),
        input_uses: z.number().int().min(0),
        output_uses: z.number().int().min(0),
        node_count: z.number().int().min(0),
        sources: sourceCounts,
        examples: z
          .array(
            z.object({
              node_type: z.string(),
              pin: z.string(),
              direction: z.enum(["input", "output"])
            })
          )
          .max(5)
      })
    )
    .max(100),
  unavailable_packs: z
    .array(
      z.object({
        id: z.string(),
        name: z.string(),
        reason: z.string()
      })
    )
    .max(100)
});
export type SdkNodeTypeInventoryOutput = z.infer<
  typeof sdkNodeTypeInventoryOutput
>;

// ── Inferred types ─────────────────────────────────────────────────

export type ReplicateStatusOutput = z.infer<typeof replicateStatusOutput>;
export type ValidateUsernameInput = z.infer<typeof validateUsernameInput>;
export type ValidateUsernameOutput = z.infer<typeof validateUsernameOutput>;
export type DummyOutput = z.infer<typeof dummyOutput>;
