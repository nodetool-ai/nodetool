/**
 * Canonical `workflow` live document operation schemas and discriminated union
 * for `documents.live.v1` and `nodetool_workflow_core` (D4 §1).
 *
 * Shared contract across TypeScript callers, `WorkspaceDocumentBackend`,
 * `nodetool-daemon`, native C++20 `nodetool_workflow_core`, N-API, and WASM.
 */
import { z } from "zod";
import {
  dynamicOutputTypeMetadata,
  dynamicSlotMetadataSchema,
  graph,
  graphNodeUiProperties,
  outputCorrelationSchema
} from "../api-schemas/workflows.js";
export {
  workflowDocumentDeltaSchema,
  type WorkflowDocumentDelta
} from "./contracts.js";

// ── Shared Value Schemas ────────────────────────────────────────────────────

export const workflowPointSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite()
});
export type WorkflowPoint = z.infer<typeof workflowPointSchema>;

export const workflowSizeSchema = z.object({
  width: z.number().finite().positive(),
  height: z.number().finite().positive()
});
export type WorkflowSize = z.infer<typeof workflowSizeSchema>;

export const workflowHexColorSchema = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/, "Color must be a 6-digit hex string (#RRGGBB)");

export const workflowPropertyStorageSchema = z.enum([
  "data",
  "dynamic_properties"
]);
export type WorkflowPropertyStorage = z.infer<
  typeof workflowPropertyStorageSchema
>;

export const workflowMoveSpaceSchema = z.enum(["relative", "absolute"]);
export type WorkflowMoveSpace = z.infer<typeof workflowMoveSpaceSchema>;

export const workflowNodeFieldNameSchema = z.enum([
  "dynamic_properties",
  "dynamic_inputs",
  "dynamic_outputs",
  "dynamic_output_correlation",
  "ui_properties",
  "parent_id"
]);
export type WorkflowNodeFieldName = z.infer<typeof workflowNodeFieldNameSchema>;

export const workflowAccessSchema = z.enum(["public", "private"]);
export type WorkflowAccess = z.infer<typeof workflowAccessSchema>;

export const workflowCommentValueSchema = z.union([
  z.string(),
  z.looseObject({
    root: z.looseObject({})
  })
]);
export type WorkflowCommentValue = z.infer<typeof workflowCommentValueSchema>;

export const workflowNodeInputSchema = z.looseObject({
  id: z.string().optional(),
  type: z.string().min(1),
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
});
export type WorkflowNodeInput = z.infer<typeof workflowNodeInputSchema>;

export const workflowEdgeInputSchema = z.looseObject({
  id: z.string().nullable().optional(),
  source: z.string().min(1),
  sourceHandle: z.string().min(1),
  target: z.string().min(1),
  targetHandle: z.string().min(1),
  ui_properties: z.record(z.string(), z.string()).nullable().optional(),
  edge_type: z.string().optional()
});
export type WorkflowEdgeInput = z.infer<typeof workflowEdgeInputSchema>;

export const workflowEdgeConnectionSchema = z.object({
  source: z.string().min(1),
  sourceHandle: z.string().min(1),
  target: z.string().min(1),
  targetHandle: z.string().min(1)
});
export type WorkflowEdgeConnection = z.infer<
  typeof workflowEdgeConnectionSchema
>;

export const workflowLinkInputSchema = z.object({
  id: z.string().optional(),
  source: z.string().min(1),
  target: z.string().min(1),
  label: z.string().nullable().optional(),
  kind: z.string().nullable().optional()
});
export type WorkflowLinkInput = z.infer<typeof workflowLinkInputSchema>;

// ── Node Ops (12) ───────────────────────────────────────────────────────────

export const workflowAddNodeOpSchema = z.object({
  op: z.literal("addNode"),
  node: workflowNodeInputSchema
});
export type WorkflowAddNodeOp = z.infer<typeof workflowAddNodeOpSchema>;

export const workflowRemoveNodesOpSchema = z.object({
  op: z.literal("removeNodes"),
  ids: z.array(z.string().min(1)).min(1),
  /** Default `true` (GUI delete cascades group children); `false` promotes children preserving absolute positions. */
  cascadeChildren: z.boolean().optional()
});
export type WorkflowRemoveNodesOp = z.infer<typeof workflowRemoveNodesOpSchema>;

export const workflowMoveNodesOpSchema = z.object({
  op: z.literal("moveNodes"),
  positions: z.record(z.string().min(1), workflowPointSchema),
  /** Default `"relative"`. */
  space: workflowMoveSpaceSchema.optional()
});
export type WorkflowMoveNodesOp = z.infer<typeof workflowMoveNodesOpSchema>;

export const workflowRenameNodeOpSchema = z.object({
  op: z.literal("renameNode"),
  id: z.string().min(1),
  title: z.string()
});
export type WorkflowRenameNodeOp = z.infer<typeof workflowRenameNodeOpSchema>;

export const workflowSetPropertyOpSchema = z.object({
  op: z.literal("setProperty"),
  id: z.string().min(1),
  name: z.string().min(1),
  value: z.unknown(),
  storage: workflowPropertyStorageSchema.optional()
});
export type WorkflowSetPropertyOp = z.infer<typeof workflowSetPropertyOpSchema>;

export const workflowRemovePropertyOpSchema = z.object({
  op: z.literal("removeProperty"),
  id: z.string().min(1),
  name: z.string().min(1),
  storage: workflowPropertyStorageSchema.optional()
});
export type WorkflowRemovePropertyOp = z.infer<
  typeof workflowRemovePropertyOpSchema
>;

export const workflowSetNodeFieldOpSchema = z.object({
  op: z.literal("setNodeField"),
  id: z.string().min(1),
  field: workflowNodeFieldNameSchema,
  value: z.unknown()
});
export type WorkflowSetNodeFieldOp = z.infer<
  typeof workflowSetNodeFieldOpSchema
>;

export const workflowSetDisabledOpSchema = z.object({
  op: z.literal("setDisabled"),
  ids: z.array(z.string().min(1)).min(1),
  disabled: z.boolean()
});
export type WorkflowSetDisabledOp = z.infer<typeof workflowSetDisabledOpSchema>;

export const workflowSetCommentOpSchema = z.object({
  op: z.literal("setComment"),
  id: z.string().min(1),
  value: workflowCommentValueSchema
});
export type WorkflowSetCommentOp = z.infer<typeof workflowSetCommentOpSchema>;

export const workflowSetCommentColorOpSchema = z.object({
  op: z.literal("setCommentColor"),
  id: z.string().min(1),
  value: workflowHexColorSchema.nullable()
});
export type WorkflowSetCommentColorOp = z.infer<
  typeof workflowSetCommentColorOpSchema
>;

export const workflowSetGroupColorOpSchema = z.object({
  op: z.literal("setGroupColor"),
  id: z.string().min(1),
  value: workflowHexColorSchema.nullable()
});
export type WorkflowSetGroupColorOp = z.infer<
  typeof workflowSetGroupColorOpSchema
>;

export const workflowPasteOpSchema = z.object({
  op: z.literal("paste"),
  fragment: graph,
  /** Default `{ x: 32, y: 32 }`. */
  offset: workflowPointSchema.optional(),
  /** Optional explicit caller ID overrides keyed by original fragment ID. */
  nodeIdOverrides: z.record(z.string().min(1), z.string().min(1)).optional(),
  edgeIdOverrides: z.record(z.string().min(1), z.string().min(1)).optional(),
  linkIdOverrides: z.record(z.string().min(1), z.string().min(1)).optional()
});
export type WorkflowPasteOp = z.infer<typeof workflowPasteOpSchema>;

// ── Connection Ops (7) ──────────────────────────────────────────────────────

export const workflowAddEdgeOpSchema = z.object({
  op: z.literal("addEdge"),
  edge: workflowEdgeInputSchema
});
export type WorkflowAddEdgeOp = z.infer<typeof workflowAddEdgeOpSchema>;

export const workflowRemoveEdgeOpSchema = z.object({
  op: z.literal("removeEdge"),
  id: z.string().min(1)
});
export type WorkflowRemoveEdgeOp = z.infer<typeof workflowRemoveEdgeOpSchema>;

export const workflowReconnectEdgeOpSchema = z.object({
  op: z.literal("reconnectEdge"),
  id: z.string().min(1),
  connection: workflowEdgeConnectionSchema
});
export type WorkflowReconnectEdgeOp = z.infer<
  typeof workflowReconnectEdgeOpSchema
>;

export const workflowInsertRerouteOpSchema = z.object({
  op: z.literal("insertReroute"),
  /** ID of the data edge to split. */
  id: z.string().min(1),
  position: workflowPointSchema,
  /** Optional explicit reroute node ID (otherwise deterministically minted from `idSeed`). */
  rerouteId: z.string().min(1).optional(),
  /** Optional explicit upstream edge ID (otherwise deterministically minted from `idSeed`). */
  upstreamEdgeId: z.string().min(1).optional()
});
export type WorkflowInsertRerouteOp = z.infer<
  typeof workflowInsertRerouteOpSchema
>;

export const workflowAddLinkOpSchema = z.object({
  op: z.literal("addLink"),
  link: workflowLinkInputSchema
});
export type WorkflowAddLinkOp = z.infer<typeof workflowAddLinkOpSchema>;

export const workflowLinkNodesOpSchema = z.object({
  op: z.literal("linkNodes"),
  ids: z.tuple([z.string().min(1), z.string().min(1)]),
  id: z.string().min(1).optional(),
  label: z.string().nullable().optional(),
  kind: z.string().nullable().optional()
});
export type WorkflowLinkNodesOp = z.infer<typeof workflowLinkNodesOpSchema>;

export const workflowRemoveLinkOpSchema = z.object({
  op: z.literal("removeLink"),
  id: z.string().min(1)
});
export type WorkflowRemoveLinkOp = z.infer<typeof workflowRemoveLinkOpSchema>;

// ── Grouping Ops (3) ────────────────────────────────────────────────────────

export const workflowGroupNodesOpSchema = z.object({
  op: z.literal("groupNodes"),
  ids: z.array(z.string().min(1)).min(1),
  /** Optional explicit group node ID (otherwise deterministically minted from `idSeed`). */
  id: z.string().min(1).optional(),
  title: z.string().optional(),
  sizes: z.record(z.string().min(1), workflowSizeSchema).optional()
});
export type WorkflowGroupNodesOp = z.infer<typeof workflowGroupNodesOpSchema>;

export const workflowUngroupNodesOpSchema = z.object({
  op: z.literal("ungroupNodes"),
  ids: z.array(z.string().min(1)).min(1)
});
export type WorkflowUngroupNodesOp = z.infer<
  typeof workflowUngroupNodesOpSchema
>;

export const workflowDetachNodesOpSchema = z.object({
  op: z.literal("detachNodes"),
  ids: z.array(z.string().min(1)).min(1)
});
export type WorkflowDetachNodesOp = z.infer<typeof workflowDetachNodesOpSchema>;

// ── Dynamic Port & Subgraph Ops (10) ────────────────────────────────────────

export const workflowAddDynamicInputOpSchema = z.object({
  op: z.literal("addDynamicInput"),
  id: z.string().min(1),
  name: z.string().min(1),
  type: dynamicOutputTypeMetadata.optional(),
  value: z.unknown().optional()
});
export type WorkflowAddDynamicInputOp = z.infer<
  typeof workflowAddDynamicInputOpSchema
>;

export const workflowRenameDynamicInputOpSchema = z.object({
  op: z.literal("renameDynamicInput"),
  id: z.string().min(1),
  name: z.string().min(1),
  newName: z.string().min(1)
});
export type WorkflowRenameDynamicInputOp = z.infer<
  typeof workflowRenameDynamicInputOpSchema
>;

export const workflowRemoveDynamicInputOpSchema = z.object({
  op: z.literal("removeDynamicInput"),
  id: z.string().min(1),
  name: z.string().min(1)
});
export type WorkflowRemoveDynamicInputOp = z.infer<
  typeof workflowRemoveDynamicInputOpSchema
>;

export const workflowSetDynamicInputTypeOpSchema = z.object({
  op: z.literal("setDynamicInputType"),
  id: z.string().min(1),
  name: z.string().min(1),
  type: dynamicOutputTypeMetadata
});
export type WorkflowSetDynamicInputTypeOp = z.infer<
  typeof workflowSetDynamicInputTypeOpSchema
>;

export const workflowAddDynamicOutputOpSchema = z.object({
  op: z.literal("addDynamicOutput"),
  id: z.string().min(1),
  name: z.string().min(1),
  type: dynamicOutputTypeMetadata
});
export type WorkflowAddDynamicOutputOp = z.infer<
  typeof workflowAddDynamicOutputOpSchema
>;

export const workflowRenameDynamicOutputOpSchema = z.object({
  op: z.literal("renameDynamicOutput"),
  id: z.string().min(1),
  name: z.string().min(1),
  newName: z.string().min(1)
});
export type WorkflowRenameDynamicOutputOp = z.infer<
  typeof workflowRenameDynamicOutputOpSchema
>;

export const workflowRemoveDynamicOutputOpSchema = z.object({
  op: z.literal("removeDynamicOutput"),
  id: z.string().min(1),
  name: z.string().min(1)
});
export type WorkflowRemoveDynamicOutputOp = z.infer<
  typeof workflowRemoveDynamicOutputOpSchema
>;

export const workflowSetChildGraphOpSchema = z.object({
  op: z.literal("setChildGraph"),
  id: z.string().min(1),
  graph
});
export type WorkflowSetChildGraphOp = z.infer<
  typeof workflowSetChildGraphOpSchema
>;

export const workflowSetChildSnapshotOpSchema = z.object({
  op: z.literal("setChildSnapshot"),
  id: z.string().min(1),
  snapshot: z.record(z.string(), z.unknown()),
  graph: graph.optional()
});
export type WorkflowSetChildSnapshotOp = z.infer<
  typeof workflowSetChildSnapshotOpSchema
>;

export const workflowPatchChatDataOpSchema = z.object({
  op: z.literal("patchChatData"),
  id: z.string().min(1),
  data: z.record(z.string(), z.unknown())
});
export type WorkflowPatchChatDataOp = z.infer<
  typeof workflowPatchChatDataOpSchema
>;

// ── Metadata & Escape-Hatch Ops (2) ─────────────────────────────────────────

export const workflowSetWorkflowMetaOpSchema = z.object({
  op: z.literal("setWorkflowMeta"),
  name: z.string().optional(),
  description: z.string().nullable().optional(),
  tags: z.array(z.string()).nullable().optional(),
  settings: z.record(z.string(), z.unknown()).nullable().optional(),
  access: workflowAccessSchema.optional()
});
export type WorkflowSetWorkflowMetaOp = z.infer<
  typeof workflowSetWorkflowMetaOpSchema
>;

export const workflowReplaceGraphOpSchema = z.object({
  op: z.literal("replaceGraph"),
  graph
});
export type WorkflowReplaceGraphOp = z.infer<
  typeof workflowReplaceGraphOpSchema
>;

// ── Canonical Discriminated Union (34 ops) ──────────────────────────────────

export const WORKFLOW_OP_NAMES = [
  "addNode",
  "removeNodes",
  "moveNodes",
  "renameNode",
  "setProperty",
  "removeProperty",
  "setNodeField",
  "setDisabled",
  "setComment",
  "setCommentColor",
  "setGroupColor",
  "paste",
  "addEdge",
  "removeEdge",
  "reconnectEdge",
  "insertReroute",
  "addLink",
  "linkNodes",
  "removeLink",
  "groupNodes",
  "ungroupNodes",
  "detachNodes",
  "addDynamicInput",
  "renameDynamicInput",
  "removeDynamicInput",
  "setDynamicInputType",
  "addDynamicOutput",
  "renameDynamicOutput",
  "removeDynamicOutput",
  "setChildGraph",
  "setChildSnapshot",
  "patchChatData",
  "setWorkflowMeta",
  "replaceGraph"
] as const;

export type WorkflowOpName = (typeof WORKFLOW_OP_NAMES)[number];

export const workflowOperationSchema = z.discriminatedUnion("op", [
  workflowAddNodeOpSchema,
  workflowRemoveNodesOpSchema,
  workflowMoveNodesOpSchema,
  workflowRenameNodeOpSchema,
  workflowSetPropertyOpSchema,
  workflowRemovePropertyOpSchema,
  workflowSetNodeFieldOpSchema,
  workflowSetDisabledOpSchema,
  workflowSetCommentOpSchema,
  workflowSetCommentColorOpSchema,
  workflowSetGroupColorOpSchema,
  workflowPasteOpSchema,
  workflowAddEdgeOpSchema,
  workflowRemoveEdgeOpSchema,
  workflowReconnectEdgeOpSchema,
  workflowInsertRerouteOpSchema,
  workflowAddLinkOpSchema,
  workflowLinkNodesOpSchema,
  workflowRemoveLinkOpSchema,
  workflowGroupNodesOpSchema,
  workflowUngroupNodesOpSchema,
  workflowDetachNodesOpSchema,
  workflowAddDynamicInputOpSchema,
  workflowRenameDynamicInputOpSchema,
  workflowRemoveDynamicInputOpSchema,
  workflowSetDynamicInputTypeOpSchema,
  workflowAddDynamicOutputOpSchema,
  workflowRenameDynamicOutputOpSchema,
  workflowRemoveDynamicOutputOpSchema,
  workflowSetChildGraphOpSchema,
  workflowSetChildSnapshotOpSchema,
  workflowPatchChatDataOpSchema,
  workflowSetWorkflowMetaOpSchema,
  workflowReplaceGraphOpSchema
]);

export type WorkflowOperation = z.infer<typeof workflowOperationSchema>;
