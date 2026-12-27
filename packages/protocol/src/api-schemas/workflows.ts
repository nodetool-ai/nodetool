import { z } from "zod";
import { strictSchema } from "./strict-schema.js";
import { isRecord } from "../predicates.js";
import { exampleNeeds } from "../example-needs.js";
import { documentMutationId, documentSchemaVersion, editingInstanceId } from "./sync.js";

// ── WorkflowRunMode ──────────────────────────────────────────────────────────

/**
 * All recognised run_mode values for a workflow row.
 *
 * Standalone modes (appear in regular workflow listings):
 *   "workflow" | null  — standard workflows (null is legacy, treated as "workflow")
 *   "chat"             — chat-oriented workflows
 *   "app"              — HTML mini-app workflows
 *   "tool"             — workflow exposed as an agent tool
 *
 * Embedded modes (excluded from standalone listings):
 *   "clip"             — timeline clip (cloned from a standalone workflow)
 *   "layer"            — image-editor layer workflow
 *   "image"            — image-editor root workflow
 */
export const workflowRunModes = [
  "workflow",
  "chat",
  "app",
  "tool",
  "clip",
  "layer",
  "image"
] as const;

export type WorkflowRunMode = (typeof workflowRunModes)[number];

export const workflowRunModeSchema = z.enum(workflowRunModes);

/**
 * Run modes that appear in standalone workflow listings.
 * Standalone listings use `run_mode IN ("workflow", null)` by default;
 * explicit filters may include "chat", "app", or "tool".
 */
export const STANDALONE_RUN_MODES = [
  "workflow",
  "chat",
  "app",
  "tool"
] as const satisfies ReadonlyArray<WorkflowRunMode>;

/**
 * Run modes that are embedded/non-standalone — always excluded from
 * regular workflow listings.
 */
export const EMBEDDED_RUN_MODES = [
  "clip",
  "layer",
  "image"
] as const satisfies ReadonlyArray<WorkflowRunMode>;

// ── Graph shapes ─────────────────────────────────────────────────────────────
// Validate the required fields of Node/Edge while allowing extra properties
// to pass through (matches the `[key: string]: unknown` index signatures on
// `Node` and `Edge` in api-types.ts / graph.ts). This rejects malformed input
// (strings, nulls, objects missing `id`/`type`) at the tRPC boundary while
// remaining permissive about unknown fields added by clients or Python.

// A single dynamic output's type metadata. Mirrors PropertyTypeMetadata in
// api-types.ts: it must be an object carrying at least a `type` string, and
// nests recursively through `type_args`. Validating this shape (instead of
// z.unknown()) rejects malformed metadata — primitives, null, or entries
// missing a type — at the tRPC boundary, while .passthrough() tolerates the
// extra transport fields clients/Python may add.
export const dynamicOutputTypeMetadata: z.ZodType = z.lazy(() =>
  z
    .object({
      type: z.string(),
      optional: z.boolean().optional(),
      values: z
        .array(z.union([z.string(), z.number()]))
        .nullable()
        .optional(),
      type_args: z.array(dynamicOutputTypeMetadata).optional(),
      type_name: z.string().nullable().optional()
    })
    .passthrough()
);

export const graphNodePosition = z
  .object({
    x: z.number(),
    y: z.number()
  })
  .passthrough();
export type GraphNodePosition = z.infer<typeof graphNodePosition>;

export const graphNodeUiProperties = z
  .object({
    position: graphNodePosition.optional(),
    width: z.number().nullable().optional(),
    height: z.number().nullable().optional(),
    zIndex: z.number().nullable().optional(),
    selectable: z.boolean().nullable().optional(),
    title: z.string().nullable().optional(),
    collapsed: z.boolean().nullable().optional(),
    bypassed: z.boolean().nullable().optional(),
    exposed_inputs: z.array(z.string()).nullable().optional(),
    exposed_inputs_hidden: z.array(z.string()).nullable().optional(),
    exposed_inputs_labeled: z.array(z.string()).nullable().optional(),
    media_fit_ratio: z.number().nullable().optional()
  })
  .passthrough();
export type GraphNodeUiProperties = z.infer<typeof graphNodeUiProperties>;

export const outputKindSchema = z.enum([
  "single",
  "iteration",
  "chunk",
  "forward",
  "aggregate"
]);

export const outputCorrelationSchema = z
  .object({
    kind: outputKindSchema,
    source: z.string(),
    group: z.string().optional(),
    collapse: z.literal("innermost").optional()
  })
  .passthrough();

export const dynamicSlotMetadataSchema = z
  .object({
    type: dynamicOutputTypeMetadata,
    description: z.string().optional(),
    default: z.unknown().optional(),
    required: z.boolean().optional(),
    min: z.number().optional(),
    max: z.number().optional()
  })
  .passthrough();

export const graphNode = z
  .object({
    id: z.string(),
    type: z.string(),
    parent_id: z.string().nullable().optional(),
    data: z.unknown().optional(),
    ui_properties: graphNodeUiProperties.nullable().optional(),
    dynamic_properties: z.record(z.string(), z.unknown()).optional(),
    dynamic_inputs: z
      .record(z.string(), z.union([z.string(), dynamicSlotMetadataSchema]))
      .optional(),
    dynamic_outputs: z.record(z.string(), dynamicOutputTypeMetadata).optional(),
    dynamic_output_correlation: z
      .record(z.string(), outputCorrelationSchema)
      .optional()
  })
  .passthrough();

export const graphEdge = z
  .object({
    id: z.string().nullable().optional(),
    source: z.string(),
    sourceHandle: z.string(),
    target: z.string(),
    targetHandle: z.string(),
    ui_properties: z.record(z.string(), z.string()).nullable().optional(),
    edge_type: z.string().optional()
  })
  .passthrough();

/** Lineage link: no value, no execution order. Kept beside `edges`. */
export const graphLink = z.object({
  id: z.string().min(1),
  source: z.string(),
  target: z.string(),
  label: z.string().nullable().optional(),
  kind: z.string().nullable().optional()
});
export type GraphLink = z.infer<typeof graphLink>;

export const graph = z.object({
  nodes: z.array(graphNode),
  edges: z.array(graphEdge),
  links: z.array(graphLink).optional()
});
export type Graph = z.infer<typeof graph>;

// ── Workflow response ────────────────────────────────────────────────────────
// Mirrors toWorkflowResponse() in http-api.ts

export const workflowResponse = z.object({
  id: z.string(),
  /** Project ownership. Optional for clients during the rollout. */
  project_id: z.string().optional(),
  access: z.string(),
  created_at: z.string().nullable().optional(),
  updated_at: z.string().nullable().optional(),
  name: z.string(),
  tool_name: z.string().nullable(),
  description: z.string().nullable().optional(),
  tags: z.array(z.string()).nullable().optional(),
  thumbnail: z.string().nullable(),
  thumbnail_url: z.string().nullable(),
  graph: graph.nullable().optional(),
  input_schema: z.unknown().nullable(),
  output_schema: z.unknown().nullable(),
  settings: z.record(z.string(), z.unknown()).nullable().optional(),
  package_name: z.string().nullable(),
  path: z.string().nullable(),
  run_mode: z.string().nullable(),
  workspace_id: z.string().nullable(),
  required_providers: z.unknown().nullable(),
  required_models: z.unknown().nullable(),
  /** Set on shipped examples: the models and keys the graph asks for. */
  needs: exampleNeeds.nullable().optional(),
  html_app: z.string().nullable(),
  app_doc: z.record(z.string(), z.unknown()).nullable().optional(),
  etag: z.string().nullable(),
  /** The schema version the stored graph was written in. See sync.ts. */
  schema_version: z.number().int().optional()
});
export type WorkflowResponse = z.infer<typeof workflowResponse>;

// ── SDK workflow interface v1 ──────────────────────────────────────────────

export const workflowInterfaceType = dynamicOutputTypeMetadata;

export const workflowInterfaceDiagnostic = z.object({
  severity: z.enum(["warning", "error"]),
  code: z.string(),
  message: z.string(),
  node_id: z.string().optional(),
  pin_name: z.string().optional()
});

const workflowInterfacePin = z.object({
  node_id: z.string(),
  name: z.string(),
  description: z.string(),
  type: workflowInterfaceType
});

export const workflowInterfaceInputPin = workflowInterfacePin.extend({
  required: z.boolean(),
  default: z.json(),
  min: z.number().optional(),
  max: z.number().optional()
});

export const workflowInterfaceOutputPin = workflowInterfacePin.extend({
  stream: z.boolean()
});

export const workflowInterfaceV1 = z.object({
  version: z.literal(1),
  workflow_id: z.string(),
  etag: z.string().nullable(),
  source: z.literal("server"),
  inputs: z.array(workflowInterfaceInputPin),
  outputs: z.array(workflowInterfaceOutputPin),
  diagnostics: z.array(workflowInterfaceDiagnostic)
});
export type WorkflowInterfaceV1Response = z.infer<typeof workflowInterfaceV1>;

export const workflowInterfaceInput = z.object({
  id: z.string().min(1),
  version: z.literal(1)
});
export type WorkflowInterfaceInput = z.infer<typeof workflowInterfaceInput>;

export const workflowInterfacesInput = z.object({
  ids: z
    .array(z.string().min(1))
    .min(1)
    .max(100)
    .refine((ids) => new Set(ids).size === ids.length, {
      message: "Workflow ids must be unique"
    }),
  version: z.literal(1)
});
export type WorkflowInterfacesInput = z.infer<typeof workflowInterfacesInput>;

export const workflowInterfaceError = z.object({
  workflow_id: z.string(),
  code: z.enum(["workflow_not_found", "invalid_graph"]),
  message: z.string()
});
export type WorkflowInterfaceError = z.infer<typeof workflowInterfaceError>;

export const workflowInterfacesOutput = z.object({
  interfaces: z.array(workflowInterfaceV1),
  errors: z.array(workflowInterfaceError)
});
export type WorkflowInterfacesOutput = z.infer<typeof workflowInterfacesOutput>;

export const sdkWorkflowSummariesInput = z.object({
  limit: z.number().int().min(1).max(100).default(50),
  cursor: z.string().optional()
});
export type SdkWorkflowSummariesInput = z.infer<
  typeof sdkWorkflowSummariesInput
>;

export const sdkWorkflowSummary = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  revision: z.string(),
  /**
   * Revision of the node registry used to derive workflow interfaces. A
   * client must refresh a cached interface when either this value or the
   * workflow revision changes.
   */
  registry_revision: z.number().int().nonnegative().nullable(),
  run_mode: z.string().nullable()
});
export type SdkWorkflowSummary = z.infer<typeof sdkWorkflowSummary>;

export const sdkWorkflowSummariesOutput = z.object({
  workflows: z.array(sdkWorkflowSummary),
  next: z.string().nullable()
});
export type SdkWorkflowSummariesOutput = z.infer<
  typeof sdkWorkflowSummariesOutput
>;

// ── list (GET /api/workflows) ─────────────────────────────────────────────────

export const listInput = z.object({
  limit: z.number().int().min(1).default(100),
  run_mode: z.string().optional(),
  mediaOutput: z.boolean().optional(),
  tag: z.string().optional(),
  project_id: z.string().optional(),
  cursor: z.string().optional()
});
export type ListInput = z.infer<typeof listInput>;

export const listOutput = z.object({
  workflows: z.array(workflowResponse),
  next: z.string().nullable()
});
export type ListOutput = z.infer<typeof listOutput>;

// ── names (GET /api/workflows/names) ─────────────────────────────────────────

export const namesOutput = z.record(z.string(), z.string());
export type NamesOutput = z.infer<typeof namesOutput>;

// ── get (GET /api/workflows/:id) ─────────────────────────────────────────────

export const getInput = z.object({
  id: z.string().min(1)
});
export type GetInput = z.infer<typeof getInput>;

// ── Workflow body for create/update ──────────────────────────────────────────

export const workflowBody = z.object({
  name: z.string().min(1),
  project_id: z.string().optional(),
  tool_name: z.string().nullable().optional(),
  package_name: z.string().nullable().optional(),
  path: z.string().nullable().optional(),
  tags: z.array(z.string()).nullable().optional(),
  description: z.string().nullable().optional(),
  thumbnail: z.string().nullable().optional(),
  thumbnail_url: z.string().nullable().optional(),
  access: z.string().default("private"),
  graph: z
    .object({
      nodes: z.array(graphNode),
      edges: z.array(graphEdge),
      links: z.array(graphLink).optional()
    })
    .nullable()
    .optional(),
  settings: z.record(z.string(), z.unknown()).nullable().optional(),
  run_mode: z.string().nullable().optional(),
  workspace_id: z.string().nullable().optional(),
  html_app: z.string().nullable().optional(),
  app_doc: z.record(z.string(), z.unknown()).nullable().optional()
});
export type WorkflowBody = z.infer<typeof workflowBody>;

// ── create (POST /api/workflows) ─────────────────────────────────────────────

export const createInput = workflowBody.extend({
  project_id: z.string().default("default"),
  // Optional query params for example-seeding
  from_example_package: z.string().optional(),
  from_example_name: z.string().optional()
});
export type CreateInput = z.infer<typeof createInput>;

// ── update (PUT /api/workflows/:id) ──────────────────────────────────────────

export const updateInput = workflowBody.extend({
  /** Strict: a save with a key the schema does not declare is refused. */
  graph: strictSchema(graph).nullable().optional(),
  id: z.string().min(1),
  expected_updated_at: z.string().optional(),
  /** See {@link editingInstanceId}. */
  editing_instance: editingInstanceId.optional(),
  /** The document schema version of `graph`, see `sync.ts`. */
  schema_version: documentSchemaVersion.optional(),
  /** See {@link documentMutationId}. */
  mutation_id: documentMutationId.optional()
});
export type UpdateInput = z.infer<typeof updateInput>;

/** The answer of `workflows.update`: the stored workflow, and whether the save was committed before. */
export const updateOutput = workflowResponse.extend({
  replayed: z.literal(true).optional()
});
export type UpdateOutput = z.infer<typeof updateOutput>;

// ── delete (DELETE /api/workflows/:id) ───────────────────────────────────────

export const deleteInput = z.object({
  id: z.string().min(1)
});
export type DeleteInput = z.infer<typeof deleteInput>;

export const deleteOutput = z.object({ ok: z.literal(true) });
export type DeleteOutput = z.infer<typeof deleteOutput>;

// ── run (POST /api/workflows/:id/run) ────────────────────────────────────────

export const runInput = z.object({
  id: z.string().min(1),
  params: z.record(z.string(), z.unknown()).optional(),
  background: z.boolean().optional()
});
export type RunInput = z.infer<typeof runInput>;

export const runOutput = z.object({
  job_id: z.string(),
  workflow_id: z.string(),
  status: z.string(),
  outputs: z.record(z.string(), z.unknown()).nullable().optional(),
  error: z.string().nullable(),
  message_count: z.number().int(),
  background: z.boolean()
});
export type RunOutput = z.infer<typeof runOutput>;

// ── autosave (POST/PUT /api/workflows/:id/autosave) ──────────────────────────

export const autosaveInput = z.object({
  id: z.string().min(1),
  graph: strictSchema(graph),
  name: z.string().optional(),
  description: z.string().optional(),
  access: z.string().optional(),
  save_type: z.string().optional(),
  client_id: z.string().optional(),
  force: z.boolean().optional(),
  max_versions: z.number().int().optional(),
  expected_updated_at: z.string().optional(),
  /** See {@link editingInstanceId}. */
  editing_instance: editingInstanceId.optional(),
  /** The document schema version of `graph`, see `sync.ts`. */
  schema_version: documentSchemaVersion.optional(),
  /** See {@link documentMutationId}. */
  mutation_id: documentMutationId.optional()
});
export type AutosaveInput = z.infer<typeof autosaveInput>;

const versionInfo = z.object({
  id: z.string(),
  version: z.number().int(),
  workflow_id: z.string(),
  save_type: z.string(),
  created_at: z.string().nullable().optional()
});

export const autosaveOutput = z.object({
  version: versionInfo.nullable(),
  message: z.string(),
  skipped: z.boolean(),
  updated_at: z.string().nullable(),
  etag: z.string().nullable().optional(),
  project_id: z.string().optional(),
  schema_version: documentSchemaVersion.optional(),
  /** The save was committed before. Nothing was written again. */
  replayed: z.boolean().optional()
});
export type AutosaveOutput = z.infer<typeof autosaveOutput>;

// ── tools (GET /api/workflows/tools) ─────────────────────────────────────────

export const toolsInput = z.object({
  limit: z.number().int().min(1).default(100)
});
export type ToolsInput = z.infer<typeof toolsInput>;

export const toolItem = z.object({
  name: z.string(),
  tool_name: z.string().nullable(),
  description: z.string().nullable()
});

export const toolsOutput = z.object({
  workflows: z.array(toolItem),
  next: z.null()
});
export type ToolsOutput = z.infer<typeof toolsOutput>;

// ── examples (GET /api/workflows/examples) ───────────────────────────────────

export const examplesInput = z.object({
  query: z.string().optional()
});
export type ExamplesInput = z.infer<typeof examplesInput>;

export const examplesOutput = z.object({
  workflows: z.array(z.unknown()),
  next: z.null()
});
export type ExamplesOutput = z.infer<typeof examplesOutput>;

// ── public workflows ─────────────────────────────────────────────────────────

export const publicListInput = z.object({
  limit: z.number().int().min(1).default(100)
});
export type PublicListInput = z.infer<typeof publicListInput>;

export const publicListOutput = z.object({
  workflows: z.array(workflowResponse),
  next: z.null()
});
export type PublicListOutput = z.infer<typeof publicListOutput>;

export const publicGetInput = z.object({
  id: z.string().min(1)
});
export type PublicGetInput = z.infer<typeof publicGetInput>;

// ── app metadata (GET /api/workflows/:id/app) ────────────────────────────────

export const appInput = z.object({
  id: z.string().min(1),
  baseUrl: z.string().optional()
});
export type AppInput = z.infer<typeof appInput>;

export const appOutput = z.object({
  workflow_id: z.string(),
  api_url: z.string()
});
export type AppOutput = z.infer<typeof appOutput>;

// ── generate-name (POST /api/workflows/:id/generate-name) ────────────────────

export const generateNameInput = z.object({
  id: z.string().min(1)
});
export type GenerateNameInput = z.infer<typeof generateNameInput>;

export const generateNameOutput = z.object({
  name: z.string()
});
export type GenerateNameOutput = z.infer<typeof generateNameOutput>;

// ── versions ─────────────────────────────────────────────────────────────────

export const versionResponse = z.object({
  id: z.string(),
  workflow_id: z.string(),
  user_id: z.string(),
  name: z.string().nullable(),
  description: z.string().nullable(),
  graph: z.unknown().nullable(),
  version: z.number().int(),
  save_type: z.string(),
  autosave_metadata: z.unknown().nullable(),
  created_at: z.string().nullable().optional()
});
export type VersionResponse = z.infer<typeof versionResponse>;

// versions list
export const versionsListInput = z.object({
  id: z.string().min(1),
  limit: z.number().int().min(1).default(100)
});
export type VersionsListInput = z.infer<typeof versionsListInput>;

export const versionsListOutput = z.object({
  versions: z.array(versionResponse)
});
export type VersionsListOutput = z.infer<typeof versionsListOutput>;

// version create (POST /api/workflows/:id/versions)
export const versionCreateInput = z.object({
  id: z.string().min(1),
  name: z.string().optional(),
  description: z.string().optional()
});
export type VersionCreateInput = z.infer<typeof versionCreateInput>;

// version get by number (GET /api/workflows/:id/versions/:version)
export const versionGetInput = z.object({
  id: z.string().min(1),
  version: z.number().int().min(1)
});
export type VersionGetInput = z.infer<typeof versionGetInput>;

// version restore (POST /api/workflows/:id/versions/:version/restore)
export const versionRestoreInput = z.object({
  id: z.string().min(1),
  version: z.number().int().min(1),
  /** The restoring editing instance. See {@link editingInstanceId}. */
  editing_instance: editingInstanceId.optional()
});
export type VersionRestoreInput = z.infer<typeof versionRestoreInput>;

// version delete by id (DELETE /api/workflows/:id/versions/:versionId)
export const versionDeleteInput = z.object({
  id: z.string().min(1),
  version_id: z.string().min(1)
});
export type VersionDeleteInput = z.infer<typeof versionDeleteInput>;

export const versionDeleteOutput = z.object({ ok: z.literal(true) });
export type VersionDeleteOutput = z.infer<typeof versionDeleteOutput>;

// ── terminalOutputs (GET /api/workflows/:id/terminal-outputs) ────────────────
// Lists the terminal media-output nodes of a workflow.
// Used by AddClipMenu to prompt the user when a workflow has multiple outputs.

export const terminalOutputsInput = z.object({
  id: z.string().min(1)
});
export type TerminalOutputsInput = z.infer<typeof terminalOutputsInput>;

export const terminalOutputItem = z.object({
  /** Node id in the workflow graph. */
  id: z.string(),
  /** Full node type string, e.g. "nodetool.output.ImageOutput". */
  type: z.string(),
  /** Resolved media type. */
  mediaType: z.enum(["image", "video", "audio"]),
  /** Human-readable node name from its `data.name` property (may be empty). */
  name: z.string()
});
export type TerminalOutputItem = z.infer<typeof terminalOutputItem>;

export const terminalOutputsOutput = z.object({
  outputs: z.array(terminalOutputItem)
});
export type TerminalOutputsOutput = z.infer<typeof terminalOutputsOutput>;

// ── exportScript ─────────────────────────────────────────────────────────────
// Convert a workflow into a JavaScript script that calls each node in order.
// `graph` is the editor's current graph; without it the saved graph is used.

export const exportScriptTarget = z.enum(["sandbox", "node"]);
export type ExportScriptTarget = z.infer<typeof exportScriptTarget>;

export const exportScriptInput = z.object({
  id: z.string().min(1),
  target: exportScriptTarget,
  graph: graph.optional()
});
export type ExportScriptInput = z.infer<typeof exportScriptInput>;

export const exportScriptPort = z.object({
  name: z.string(),
  type: z.string()
});

export const exportScriptOutput = z.object({
  code: z.string(),
  /** Suggested file name: `<workflow>.js` for sandbox, `.mjs` for Node.js. */
  filename: z.string(),
  inputs: z.array(exportScriptPort),
  outputs: z.array(exportScriptPort),
  /** Nodes the script refuses to run. Non-empty means the script throws. */
  unsupported: z.array(
    z.object({ node_id: z.string(), node_type: z.string(), message: z.string() })
  )
});
export type ExportScriptOutput = z.infer<typeof exportScriptOutput>;

// ── sharing ──────────────────────────────────────────────────────────────────
// Private sharing: the owner mints role-scoped share links; any authenticated
// user who redeems one becomes a collaborator ("viewer" opens and runs,
// "editor" also modifies). A "public" link grants nothing: anyone holding it
// can read the workflow, and a signed-in user can copy it into their own
// workflows. See packages/models workflow-collaborator/share.

export const collaboratorRoleSchema = z.enum(["viewer", "editor"]);
export type CollaboratorRoleValue = z.infer<typeof collaboratorRoleSchema>;

export const shareRoleSchema = z.enum(["viewer", "editor", "public"]);
export type ShareRoleValue = z.infer<typeof shareRoleSchema>;

/**
 * What a viewer may do beyond opening a document: read its history,
 * download its original files, duplicate it. All off by default. An editor
 * and the owner may do all three.
 */
export const shareOptionsSchema = z.object({
  allow_history: z.boolean(),
  allow_download: z.boolean(),
  allow_duplicate: z.boolean()
});
export type ShareOptionsValue = z.infer<typeof shareOptionsSchema>;

/** The options to change. An option left out keeps its value. */
export const shareOptionsPatch = shareOptionsSchema.partial();
export type ShareOptionsPatch = z.infer<typeof shareOptionsPatch>;

/** Where a grant comes from. */
export const accessSourceSchema = z.enum([
  "owner",
  "invitation",
  "link",
  "public"
]);
export type AccessSourceValue = z.infer<typeof accessSourceSchema>;

/** One grant that covers the caller or a person on the document. */
export const accessGrantItem = z.object({
  source: accessSourceSchema,
  /** The grant row, null for the owner and for public access. */
  grant_id: z.string().nullable(),
  /** The link of a link grant, else null. */
  share_id: z.string().nullable(),
  role: z.enum(["owner", "editor", "viewer"]),
  options: shareOptionsSchema,
  /** A link grant whose link admits nobody new. Its options stay live. */
  link_disabled: z.boolean()
});
export type AccessGrantItem = z.infer<typeof accessGrantItem>;

/**
 * A person's effective access (P1 to P6 of the PRD): the highest role among
 * the grants, each option on when any grant turns it on, and the grants
 * that give the role and each option.
 */
export const effectiveAccessItem = z.object({
  role: z.enum(["owner", "editor", "viewer"]),
  options: shareOptionsSchema,
  grants: z.array(accessGrantItem),
  /** Indexes into `grants`: which give the role and each option. */
  given_by: z.object({
    role: z.array(z.number().int()),
    allow_history: z.array(z.number().int()),
    allow_download: z.array(z.number().int()),
    allow_duplicate: z.array(z.number().int())
  })
});
export type EffectiveAccessItem = z.infer<typeof effectiveAccessItem>;

/** A person on the document, with their effective access (P6). */
export const sharingPersonItem = z.object({
  user_id: z.string(),
  display_name: z.string().nullable().optional(),
  email: z.string().nullable().optional(),
  /** True for a guest, whose name is self-chosen and proves nothing. */
  is_guest: z.boolean().optional(),
  access: effectiveAccessItem
});
export type SharingPersonItem = z.infer<typeof sharingPersonItem>;

export const collaboratorItem = z.object({
  workflow_id: z.string(),
  user_id: z.string(),
  role: collaboratorRoleSchema,
  invited_by: z.string(),
  created_at: z.string().nullable().optional(),
  /** From the user directory, when the collaborator has signed in through SSO. */
  display_name: z.string().nullable().optional(),
  email: z.string().nullable().optional(),
  /** The link this grant came from, null for an invitation. */
  share_id: z.string().nullable().optional(),
  /** An invitation's own options. A link grant reads its link's. */
  options: shareOptionsSchema.optional()
});
export type CollaboratorItem = z.infer<typeof collaboratorItem>;

export const shareItem = z.object({
  id: z.string(),
  workflow_id: z.string(),
  token: z.string(),
  role: shareRoleSchema,
  created_at: z.string().nullable().optional(),
  /** Same as `disabled_at`. Kept for older clients. */
  revoked_at: z.string().nullable().optional(),
  disabled_at: z.string().nullable().optional(),
  options: shareOptionsSchema.optional(),
  /** A notice for the owner, such as `history_off`, until dismissed. */
  owner_notice: z.string().nullable().optional()
});
export type ShareItem = z.infer<typeof shareItem>;

export const sharingGetInput = z.object({ id: z.string().min(1) });
export type SharingGetInput = z.infer<typeof sharingGetInput>;

export const sharingGetOutput = z.object({
  collaborators: z.array(collaboratorItem),
  shares: z.array(shareItem),
  /** Each person once, with their effective role and options (P6). */
  people: z.array(sharingPersonItem).optional()
});
export type SharingGetOutput = z.infer<typeof sharingGetOutput>;

export const sharingCreateLinkInput = z.object({
  id: z.string().min(1),
  role: shareRoleSchema
});
export type SharingCreateLinkInput = z.infer<typeof sharingCreateLinkInput>;

export const sharingRevokeLinkInput = z.object({
  id: z.string().min(1),
  share_id: z.string().min(1)
});
export type SharingRevokeLinkInput = z.infer<typeof sharingRevokeLinkInput>;

export const sharingSetRoleInput = z.object({
  id: z.string().min(1),
  user_id: z.string().min(1),
  role: collaboratorRoleSchema
});
export type SharingSetRoleInput = z.infer<typeof sharingSetRoleInput>;

export const sharingRemoveCollaboratorInput = z.object({
  id: z.string().min(1),
  user_id: z.string().min(1)
});
export type SharingRemoveCollaboratorInput = z.infer<
  typeof sharingRemoveCollaboratorInput
>;

/**
 * Give a person from the user directory access by name, without a link.
 * The options are the invitation's own.
 */
export const sharingInviteInput = sharingSetRoleInput.extend({
  options: shareOptionsPatch.optional()
});
export type SharingInviteInput = z.infer<typeof sharingInviteInput>;

/** Change a link's options. They apply to everyone who joined through it. */
export const sharingSetLinkOptionsInput = z.object({
  id: z.string().min(1),
  share_id: z.string().min(1),
  options: shareOptionsPatch
});
export type SharingSetLinkOptionsInput = z.infer<
  typeof sharingSetLinkOptionsInput
>;

/** Change the options of a person's invitation. */
export const sharingSetInvitationOptionsInput = z.object({
  id: z.string().min(1),
  user_id: z.string().min(1),
  options: shareOptionsPatch
});
export type SharingSetInvitationOptionsInput = z.infer<
  typeof sharingSetInvitationOptionsInput
>;

/** The caller's role and options on a workflow, null without access. */
export const sharingAccessOutput = z.object({
  access: effectiveAccessItem.nullable()
});
export type SharingAccessOutput = z.infer<typeof sharingAccessOutput>;

/** Dismiss the owner notice on a link. */
export const sharingDismissNoticeInput = sharingRevokeLinkInput;
export type SharingDismissNoticeInput = z.infer<
  typeof sharingDismissNoticeInput
>;

export const sharingOkOutput = z.object({ ok: z.literal(true) });
export type SharingOkOutput = z.infer<typeof sharingOkOutput>;

export const sharingAcceptInput = z.object({ token: z.string().min(1) });
export type SharingAcceptInput = z.infer<typeof sharingAcceptInput>;

export const sharingAcceptOutput = z.object({
  workflow: workflowResponse,
  role: collaboratorRoleSchema
});
export type SharingAcceptOutput = z.infer<typeof sharingAcceptOutput>;

export const sharingPublicTokenInput = z.object({ token: z.string().min(1) });
export type SharingPublicTokenInput = z.infer<typeof sharingPublicTokenInput>;

/** What a public link shows: the graph and its label, nothing about the owner. */
export const publicSharedWorkflow = workflowResponse.pick({
  name: true,
  description: true,
  tags: true,
  graph: true
});
export type PublicSharedWorkflow = z.infer<typeof publicSharedWorkflow>;

export const myRoleInput = z.object({ id: z.string().min(1) });
export type MyRoleInput = z.infer<typeof myRoleInput>;

export const myRoleOutput = z.object({
  role: z.enum(["owner", "editor", "viewer"]).nullable()
});
export type MyRoleOutput = z.infer<typeof myRoleOutput>;

export const sharedWithMeInput = z.object({
  limit: z.number().int().min(1).max(200).default(100)
});
export type SharedWithMeInput = z.infer<typeof sharedWithMeInput>;

export const sharedWorkflowItem = workflowResponse.extend({
  shared_role: collaboratorRoleSchema
});
export type SharedWorkflowItem = z.infer<typeof sharedWorkflowItem>;

export const sharedWithMeOutput = z.object({
  workflows: z.array(sharedWorkflowItem)
});
export type SharedWithMeOutput = z.infer<typeof sharedWithMeOutput>;

// ── Guided setup (PRD § 11.5) ────────────────────────────────────────────────
// The Workflow creation flow keeps its state on the workflow it produces, under
// `settings.setup`. One optional field on an existing bag: a workflow saved
// before the flow existed has no `setup` key, parses fine, and opens as the
// editor it always did.

/** Where a workflow sits in the guided setup. One built before it reads "done". */
export const workflowSetupStage = z.enum([
  "idea",
  "category",
  "review",
  "setup",
  "done"
]);
export type WorkflowSetupStage = z.infer<typeof workflowSetupStage>;

/** How the finished workflow is meant to be run (PRD § 11.3). */
export const workflowSetupRunMode = z.enum(["manual", "app", "trigger"]);
export type WorkflowSetupRunMode = z.infer<typeof workflowSetupRunMode>;

export const workflowPlanInput = z
  .object({
    name: z.string(),
    type: z.string(),
    /** Prefilled sample the test run uses. Editable on the setup step. */
    sample: z.unknown().optional()
  })
  .passthrough();
export type WorkflowPlanInput = z.infer<typeof workflowPlanInput>;

export const workflowPlanStep = z
  .object({
    id: z.string(),
    title: z.string(),
    summary: z.string(),
    /**
     * The registry node type this step maps to, or null when the planner could
     * not name one. Null blocks step 3 rather than the build (D23): a step the
     * plan cannot name never reaches `ui_add_node`.
     */
    node_type: z.string().nullable(),
    /** "language" | "image" | "video" | "audio" — the model tile row it needs. */
    model_role: z.string().optional(),
    /**
     * The JavaScript body of a Code-node step: a data step no registry node
     * does (parse a CSV, reshape JSON). A step that carries code is a Code step.
     */
    code: z.string().optional(),
    /**
     * The input and output handles a Code step's body uses, in wiring order,
     * when they are not the planner's `input` and `output` — a step made from
     * a Code-node snippet reads `inputs.text` and returns `{ output }`.
     */
    code_inputs: z.array(z.string()).optional(),
    code_outputs: z.array(z.string()).optional()
  })
  .passthrough();
export type WorkflowPlanStep = z.infer<typeof workflowPlanStep>;

export const workflowPlanOutput = z
  .object({ name: z.string(), type: z.string() })
  .passthrough();
export type WorkflowPlanOutput = z.infer<typeof workflowPlanOutput>;

export const workflowSetupPlan = z
  .object({
    inputs: z.array(workflowPlanInput).default([]),
    steps: z.array(workflowPlanStep).default([]),
    outputs: z.array(workflowPlanOutput).default([])
  })
  .passthrough();
export type WorkflowSetupPlan = z.infer<typeof workflowSetupPlan>;

/**
 * The model that writes the plan. Kept on the workflow rather than in the
 * flow's own state so a reload plans with the model the creator picked — the
 * default is whichever model the provider list returns first, and that one can
 * be out of quota or retired.
 */
export const workflowSetupPlannerModel = z
  .object({ provider: z.string(), id: z.string() })
  .passthrough();
export type WorkflowSetupPlannerModel = z.infer<
  typeof workflowSetupPlannerModel
>;

export const workflowSetup = z
  .object({
    stage: workflowSetupStage.default("done"),
    brief: z.string().default(""),
    category: z.string().optional(),
    plan: workflowSetupPlan.optional(),
    planner_model: workflowSetupPlannerModel.optional(),
    run_mode: workflowSetupRunMode.optional()
  })
  .passthrough();
export type WorkflowSetup = z.infer<typeof workflowSetup>;

/**
 * A workflow's `settings` bag, with the one field this flow owns. Additive and
 * permissive on purpose: `settings` is a client-owned record shared with
 * `hide_ui` and whatever else a surface put there, so anything but `setup`
 * travels untouched.
 */
export const workflowSettingsWithSetup = z
  .object({ setup: workflowSetup.optional() })
  .passthrough();
export type WorkflowSettingsWithSetup = z.infer<
  typeof workflowSettingsWithSetup
>;

/**
 * Read `settings.setup` off a workflow's settings bag.
 *
 * Returns null both for a workflow that never went through the flow and for one
 * whose `setup` is malformed — the flow then does not open, which is the same
 * thing the creator sees today. Callers get a stage or nothing, never a
 * half-parsed plan.
 */
export function readWorkflowSetup(settings: unknown): WorkflowSetup | null {
  const parsed = workflowSettingsWithSetup.safeParse(settings ?? {});
  return parsed.success ? (parsed.data.setup ?? null) : null;
}

/**
 * Merge a patch into `settings.setup` and hand back the whole settings bag.
 * The flow writes one field at a time (the brief as it is typed, then the
 * category, then the plan), and every write has to leave the rest of the bag —
 * and the rest of `setup` — alone.
 */
export function writeWorkflowSetup(
  settings: unknown,
  patch: Partial<WorkflowSetup>
): Record<string, unknown> {
  const parsed = workflowSettingsWithSetup.safeParse(settings ?? {});
  // Keep the caller's own keys even when `setup` does not parse. A `setup` a
  // newer client or an agent wrote — a stage outside this build's enum, say —
  // fails the parse, and starting from `{}` would drop every sibling setting
  // (`hide_ui` and the rest) on the next write. Only `setup` is replaced.
  const base: Record<string, unknown> = parsed.success
    ? { ...parsed.data }
    : isRecord(settings)
      ? { ...settings }
      : {};
  const current = parsed.success ? (parsed.data.setup ?? null) : null;
  base["setup"] = workflowSetup.parse({
    stage: "idea",
    brief: "",
    ...(current ?? {}),
    ...patch
  });
  return base;
}

// ── Guided game setup (game-prd § 5.1) ───────────────────────────────────────
// The Game flow's document is a workflow too (D25), so its state is a second
// optional bag beside `settings.setup`. A workflow saved before this flow
// existed has no `game` key, parses fine, and opens as the editor it always
// did — and a workflow that went through the Workflow flow keeps its `setup`
// untouched when the Game flow writes.

/** Where a workflow sits in the guided game setup. One built before it reads "done". */
export const gameSetupStage = z.enum([
  "idea",
  "template",
  "review",
  "look",
  "done"
]);
export type GameSetupStage = z.infer<typeof gameSetupStage>;

/** One playable or enemy character, bound to the spritesheet slot it fills. */
export const gameCastMember = z
  .object({
    /** The spritesheet slot this character fills. */
    slot_id: z.string(),
    name: z.string(),
    /** Silhouette, colours, proportions; no pose — the slot prompt sets that. */
    descriptor: z.string()
  })
  .passthrough();
export type GameCastMember = z.infer<typeof gameCastMember>;

export const gameEnemy = z
  .object({
    slot_id: z.string(),
    name: z.string(),
    behaviour: z.string()
  })
  .passthrough();
export type GameEnemy = z.infer<typeof gameEnemy>;

/**
 * The subject half of one slot's prompt. Style words, pixel size and sheet
 * boilerplate are added by `gameSlotPrompt`, never stored here.
 */
export const gameSlotPrompt = z
  .object({
    slot_id: z.string(),
    prompt: z.string()
  })
  .passthrough();
export type GameSlotPrompt = z.infer<typeof gameSlotPrompt>;

/** How big the generated level is: rooms, gems and enemies scale with it. */
export const GAME_LEVEL_SIZES = ["small", "medium", "large"] as const;
/** How hard the generated level plays: health, enemy speed and hazard count. */
export const GAME_LEVEL_DIFFICULTIES = ["relaxed", "normal", "hard"] as const;

/** The level the build generates. Missing fields build a medium, normal level. */
export const gameDesignLayout = z
  .object({
    size: z.enum(GAME_LEVEL_SIZES).optional(),
    difficulty: z.enum(GAME_LEVEL_DIFFICULTIES).optional()
  })
  .passthrough();
export type GameDesignLayout = z.infer<typeof gameDesignLayout>;

export const gameDesign = z
  .object({
    title: z.string(),
    premise: z.string(),
    core_loop: z.string(),
    player_verbs: z.array(z.string()).default([]),
    enemies: z.array(gameEnemy).default([]),
    level: z.string(),
    win: z.string(),
    lose: z.string(),
    cast: z.array(gameCastMember).default([]),
    slot_prompts: z.array(gameSlotPrompt).default([]),
    layout: gameDesignLayout.optional()
  })
  .passthrough();
export type GameDesign = z.infer<typeof gameDesign>;

/**
 * The model that writes the design. Kept on the workflow for the same reason
 * the Workflow flow keeps its planner model: a reload designs with the model
 * the creator picked, not with whatever the provider list returns first.
 */
export const gameSetupModel = z
  .object({ provider: z.string(), id: z.string() })
  .passthrough();
export type GameSetupModel = z.infer<typeof gameSetupModel>;

export const gameSetup = z
  .object({
    stage: gameSetupStage.default("done"),
    brief: z.string().default(""),
    /** Native manifest template id. */
    template: z.string().optional(),
    /** Built-in game that receives staged assets from this workflow. */
    game_id: z.string().optional(),
    designer_model: gameSetupModel.optional(),
    design: gameDesign.optional(),
    /**
     * What the stored design was written from, so the template step can tell
     * "keep it" from "re-design". `${template}\n${brief}`, written by
     * `designSourceOf`.
     */
    design_source: z.string().optional(),
    /**
     * Slot keys the design parser filled because the designer skipped them,
     * as `slot_prompts.<id>` and `cast.<id>`, so the review can still point
     * them out after a reload.
     */
    design_filled: z.array(z.string()).optional(),
    /**
     * What each slot of the recorded game was drawn from: the slot id mapped
     * to `${provider}:${model}` and the full prompt, one per line. A rebuild
     * skips a slot whose art is still bound and whose source is unchanged.
     */
    drawn_slots: z.record(z.string(), z.string()).optional(),
    style_entity_id: z.string().optional(),
    /** `${provider}:${id}` tile id of the text-to-image model. */
    image_model: z.string().optional(),
    /** Registry node type of the sound-effect generator, absent for placeholders. */
    sfx_node_type: z.string().optional(),
    /** Tile id of the music model, absent for placeholders. */
    music_model: z.string().optional(),
    project_name: z.string().optional()
  })
  .passthrough();
export type GameSetup = z.infer<typeof gameSetup>;

/**
 * A workflow's `settings` bag with the one field the Game flow owns. Same
 * additive, permissive shape as {@link workflowSettingsWithSetup}: `hide_ui`,
 * `setup` and whatever else a surface put there travel untouched.
 */
export const workflowSettingsWithGame = z
  .object({ game: gameSetup.optional() })
  .passthrough();
export type WorkflowSettingsWithGame = z.infer<typeof workflowSettingsWithGame>;

/**
 * Read `settings.game` off a workflow's settings bag.
 *
 * Null both for a workflow that never went through the flow and for one whose
 * `game` is malformed — the flow then does not open, which is what a creator
 * sees today. Callers get a stage or nothing, never a half-parsed design.
 */
export function readGameSetup(settings: unknown): GameSetup | null {
  const parsed = workflowSettingsWithGame.safeParse(settings ?? {});
  return parsed.success ? (parsed.data.game ?? null) : null;
}

/**
 * Merge a patch into `settings.game` and hand back the whole settings bag.
 *
 * As with `writeWorkflowSetup`, the caller's own keys survive even when `game`
 * does not parse — a `game` a newer client wrote fails this build's parse, and
 * starting from `{}` would drop `hide_ui`, `setup` and every other sibling on
 * the next write. Only `game` is replaced.
 */
export function writeGameSetup(
  settings: unknown,
  patch: Partial<GameSetup>
): Record<string, unknown> {
  const parsed = workflowSettingsWithGame.safeParse(settings ?? {});
  const base: Record<string, unknown> = parsed.success
    ? { ...parsed.data }
    : isRecord(settings)
      ? { ...settings }
      : {};
  const current = parsed.success ? (parsed.data.game ?? null) : null;
  base["game"] = gameSetup.parse({
    stage: "idea",
    brief: "",
    ...(current ?? {}),
    ...patch
  });
  return base;
}
