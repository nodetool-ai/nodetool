/**
 * Canonical live document operation schemas, discriminated unions (`"op"`),
 * and incremental delta schemas for the six Phase 5 document kinds:
 * `image_document` (`sketch`), `application`, `jsscript`, `game`, `model3d`,
 * and `text-document` (D5 §1–2, D7 Phase 5).
 *
 * Shared by Stage-A DI TypeScript patch reducers (`@nodetool-ai/websocket`)
 * and Stage-B Qt-free C++20 cores (`native/document-cores/extras/`).
 */
import { z } from "zod";
import { jsScriptPalette, jsScriptPort, jsScriptTestCase } from "../api-schemas/js-scripts.js";
import { operationTarget, resourceKind } from "../api-schemas/applications.js";

// ── Shared Primitives ───────────────────────────────────────────────────────

const nonEmptyId = z.string().min(1);
const nonNegInt = z.number().int().nonnegative();
const finiteNumber = z.number().finite();

/** Content-addressed raster layer blob reference: `ntlayer:<64-hex-sha256>`. */
export const SKETCH_LAYER_BLOB_REF_PREFIX = "ntlayer:";
export const SKETCH_LAYER_BLOB_REF_PATTERN = /^ntlayer:[0-9a-f]{64}$/;
export const sketchLayerBlobRefSchema = z
  .string()
  .regex(
    SKETCH_LAYER_BLOB_REF_PATTERN,
    "A sketch layer blob ref must be ntlayer:<64 lowercase hex sha256>"
  );
export type SketchLayerBlobRef = z.infer<typeof sketchLayerBlobRefSchema>;

export const sha256HexSchema = z
  .string()
  .regex(/^[0-9a-f]{64}$/, "Expected 64 lowercase hex SHA-256 characters");

export const vec3Schema = z.tuple([finiteNumber, finiteNumber, finiteNumber]);
export type Vec3Tuple = z.infer<typeof vec3Schema>;

export const metaPatchDeltaSchema = z.object({
  set: z.record(z.string(), z.unknown()),
  unset: z.array(z.string())
});
export type MetaPatchDelta = z.infer<typeof metaPatchDeltaSchema>;

export const EXTRA_DOCUMENT_KINDS = [
  "image_document",
  "application",
  "jsscript",
  "game",
  "model3d",
  "text-document"
] as const;
export type ExtraDocumentKind = (typeof EXTRA_DOCUMENT_KINDS)[number];

// ═══════════════════════════════════════════════════════════════════════════
// 1. SKETCH (`image_document`)
// ═══════════════════════════════════════════════════════════════════════════

export const sketchLayerTypeSchema = z.enum(["raster", "mask", "group", "vector"]);
export type SketchLayerType = z.infer<typeof sketchLayerTypeSchema>;

export const sketchTransformSchema = z.object({
  x: finiteNumber.optional(),
  y: finiteNumber.optional(),
  scaleX: finiteNumber.optional(),
  scaleY: finiteNumber.optional(),
  rotation: finiteNumber.optional()
});
export type SketchTransform = z.infer<typeof sketchTransformSchema>;

export const sketchBoundsSchema = z.object({
  x: finiteNumber,
  y: finiteNumber,
  width: finiteNumber.nonnegative(),
  height: finiteNumber.nonnegative()
});
export type SketchBounds = z.infer<typeof sketchBoundsSchema>;

export const sketchLayerInputSchema = z.looseObject({
  id: nonEmptyId.optional(),
  name: z.string(),
  type: sketchLayerTypeSchema,
  visible: z.boolean().default(true),
  locked: z.boolean().default(false),
  opacity: finiteNumber.min(0).max(1).default(1),
  blendMode: z.string().default("normal"),
  parentId: nonEmptyId.nullable().optional(),
  exposedAsInput: z.boolean().optional(),
  exposedAsOutput: z.boolean().optional(),
  blobRef: sketchLayerBlobRefSchema.nullable().optional(),
  data: z.string().nullable().optional(),
  transform: sketchTransformSchema.optional(),
  contentBounds: sketchBoundsSchema.nullable().optional()
});
export type SketchLayerInput = z.infer<typeof sketchLayerInputSchema>;

export const sketchLayerPatchSchema = z.looseObject({
  name: z.string().optional(),
  visible: z.boolean().optional(),
  locked: z.boolean().optional(),
  opacity: finiteNumber.min(0).max(1).optional(),
  blendMode: z.string().optional(),
  parentId: nonEmptyId.nullable().optional(),
  exposedAsInput: z.boolean().optional(),
  exposedAsOutput: z.boolean().optional(),
  blobRef: sketchLayerBlobRefSchema.nullable().optional(),
  transform: sketchTransformSchema.optional(),
  contentBounds: sketchBoundsSchema.nullable().optional()
});
export type SketchLayerPatch = z.infer<typeof sketchLayerPatchSchema>;

export const sketchAddLayerOpSchema = z.object({
  op: z.literal("addLayer"),
  layer: sketchLayerInputSchema,
  index: nonNegInt.optional()
});
export const sketchRemoveLayerOpSchema = z.object({
  op: z.literal("removeLayer"),
  layerId: nonEmptyId,
  cascadeChildren: z.boolean().default(true)
});
export const sketchUpdateLayerOpSchema = z.object({
  op: z.literal("updateLayer"),
  layerId: nonEmptyId,
  patch: sketchLayerPatchSchema
});
export const sketchSetLayerVisibilityOpSchema = z.object({
  op: z.literal("setLayerVisibility"),
  layerId: nonEmptyId,
  visible: z.boolean()
});
export const sketchSetLayerOpacityOpSchema = z.object({
  op: z.literal("setLayerOpacity"),
  layerId: nonEmptyId,
  opacity: finiteNumber.min(0).max(1)
});
export const sketchSetLayerBlendModeOpSchema = z.object({
  op: z.literal("setLayerBlendMode"),
  layerId: nonEmptyId,
  blendMode: nonEmptyId
});
export const sketchSetLayerTransformOpSchema = z.object({
  op: z.literal("setLayerTransform"),
  layerId: nonEmptyId,
  transform: sketchTransformSchema
});
export const sketchSetLayerBlobRefOpSchema = z.object({
  op: z.literal("setLayerBlobRef"),
  layerId: nonEmptyId,
  blobRef: sketchLayerBlobRefSchema.nullable(),
  contentBounds: sketchBoundsSchema.nullable().optional()
});
export const sketchReorderLayersOpSchema = z.object({
  op: z.literal("reorderLayers"),
  orderedLayerIds: z.array(nonEmptyId)
});
export const sketchMoveLayerOpSchema = z.object({
  op: z.literal("moveLayer"),
  layerId: nonEmptyId,
  parentId: nonEmptyId.nullable(),
  index: nonNegInt.optional()
});
export const sketchSetActiveLayerOpSchema = z.object({
  op: z.literal("setActiveLayer"),
  layerId: nonEmptyId.nullable()
});
export const sketchSetMaskLayerOpSchema = z.object({
  op: z.literal("setMaskLayer"),
  layerId: nonEmptyId.nullable()
});
export const sketchSetCanvasOpSchema = z.object({
  op: z.literal("setCanvas"),
  width: finiteNumber.positive().optional(),
  height: finiteNumber.positive().optional(),
  backgroundColor: z.string().optional()
});
export const sketchUpsertLayerBindingOpSchema = z.object({
  op: z.literal("upsertLayerBinding"),
  binding: z.looseObject({
    layerId: nonEmptyId
  })
});
export const sketchRemoveLayerBindingOpSchema = z.object({
  op: z.literal("removeLayerBinding"),
  layerId: nonEmptyId
});
export const sketchSetSetupOpSchema = z.object({
  op: z.literal("setSketchSetup"),
  setup: z.looseObject({}).nullable()
});
export const sketchReplaceOpSchema = z.object({
  op: z.literal("replaceSketch"),
  document: z.looseObject({})
});

export const SKETCH_OP_NAMES = [
  "addLayer",
  "removeLayer",
  "updateLayer",
  "setLayerVisibility",
  "setLayerOpacity",
  "setLayerBlendMode",
  "setLayerTransform",
  "setLayerBlobRef",
  "reorderLayers",
  "moveLayer",
  "setActiveLayer",
  "setMaskLayer",
  "setCanvas",
  "upsertLayerBinding",
  "removeLayerBinding",
  "setSketchSetup",
  "replaceSketch"
] as const;
export type SketchOpName = (typeof SKETCH_OP_NAMES)[number];

export const sketchOperationSchema = z.discriminatedUnion("op", [
  sketchAddLayerOpSchema,
  sketchRemoveLayerOpSchema,
  sketchUpdateLayerOpSchema,
  sketchSetLayerVisibilityOpSchema,
  sketchSetLayerOpacityOpSchema,
  sketchSetLayerBlendModeOpSchema,
  sketchSetLayerTransformOpSchema,
  sketchSetLayerBlobRefOpSchema,
  sketchReorderLayersOpSchema,
  sketchMoveLayerOpSchema,
  sketchSetActiveLayerOpSchema,
  sketchSetMaskLayerOpSchema,
  sketchSetCanvasOpSchema,
  sketchUpsertLayerBindingOpSchema,
  sketchRemoveLayerBindingOpSchema,
  sketchSetSetupOpSchema,
  sketchReplaceOpSchema
]);
export type SketchOperation = z.infer<typeof sketchOperationSchema>;

export const sketchDocumentDeltaSchema = z.object({
  kind: z.literal("image_document"),
  layers: z
    .object({
      removed: z.array(z.string()).optional(),
      upserted: z.array(z.record(z.string(), z.unknown())).optional(),
      order: z.array(z.string()).optional()
    })
    .optional(),
  bindings: z
    .object({
      removed: z.array(z.string()).optional(),
      upserted: z.array(z.record(z.string(), z.unknown())).optional(),
      order: z.array(z.string()).optional()
    })
    .optional(),
  canvas: z
    .object({
      width: finiteNumber.positive().optional(),
      height: finiteNumber.positive().optional(),
      backgroundColor: z.string().optional(),
      unset: z.array(z.string()).optional(),
      replaced: z.boolean().optional(),
      canvas: z.record(z.string(), z.unknown()).nullable().optional()
    })
    .optional(),
  meta: metaPatchDeltaSchema.optional()
});
export type SketchDocumentDelta = z.infer<typeof sketchDocumentDeltaSchema>;

// ═══════════════════════════════════════════════════════════════════════════
// 2. APPLICATION (`application`)
// ═══════════════════════════════════════════════════════════════════════════

export const applicationOperationInputSchema = z.looseObject({
  id: nonEmptyId.optional(),
  name: z.string().optional(),
  workflowId: z.string(),
  workflowVersion: finiteNumber.optional(),
  target: operationTarget.optional(),
  inputs: z.record(z.string(), z.unknown()).optional(),
  outputs: z.record(z.string(), z.unknown()).optional(),
  policy: z.enum(["parallel", "replace", "queue"]).optional(),
  timeoutMs: finiteNumber.positive().optional(),
  agentTask: z.string().optional()
});

export const applicationVariableInputSchema = z.looseObject({
  id: nonEmptyId.optional(),
  name: z.string().optional(),
  type: z
    .object({ type: z.string(), optional: z.boolean().optional() })
    .nullable()
    .optional(),
  default: z.unknown().optional(),
  scope: z.enum(["instance", "user"]).optional(),
  persist: z.boolean().optional()
});

export const applicationResourceInputSchema = z.looseObject({
  id: nonEmptyId.optional(),
  name: z.string().optional(),
  kind: resourceKind,
  scope: z.object({
    projectId: z.string().optional(),
    fixedId: z.string().optional()
  }),
  operations: z.array(z.enum(["read", "create", "update", "delete"])).optional()
});

export const applicationUiNodeSchema = z.looseObject({
  type: nonEmptyId,
  props: z.looseObject({
    id: nonEmptyId
  })
});

export const applicationAddOperationOpSchema = z.object({
  op: z.literal("addOperation"),
  operation: applicationOperationInputSchema
});
export const applicationUpdateOperationOpSchema = z.object({
  op: z.literal("updateOperation"),
  operationId: nonEmptyId,
  patch: z.record(z.string(), z.unknown())
});
export const applicationRemoveOperationOpSchema = z.object({
  op: z.literal("removeOperation"),
  operationId: nonEmptyId
});
export const applicationAddVariableOpSchema = z.object({
  op: z.literal("addVariable"),
  variable: applicationVariableInputSchema
});
export const applicationUpdateVariableOpSchema = z.object({
  op: z.literal("updateVariable"),
  variableId: nonEmptyId,
  patch: z.record(z.string(), z.unknown())
});
export const applicationRemoveVariableOpSchema = z.object({
  op: z.literal("removeVariable"),
  variableId: nonEmptyId
});
export const applicationAddResourceOpSchema = z.object({
  op: z.literal("addResource"),
  resource: applicationResourceInputSchema
});
export const applicationUpdateResourceOpSchema = z.object({
  op: z.literal("updateResource"),
  resourceId: nonEmptyId,
  patch: z.record(z.string(), z.unknown())
});
export const applicationRemoveResourceOpSchema = z.object({
  op: z.literal("removeResource"),
  resourceId: nonEmptyId
});
export const applicationSetUiRootPropsOpSchema = z.object({
  op: z.literal("setUiRootProps"),
  props: z.record(z.string(), z.unknown())
});
export const applicationUpsertUiNodeOpSchema = z.object({
  op: z.literal("upsertUiNode"),
  node: applicationUiNodeSchema,
  zone: nonEmptyId.optional(),
  index: nonNegInt.optional()
});
export const applicationRemoveUiNodeOpSchema = z.object({
  op: z.literal("removeUiNode"),
  nodeId: nonEmptyId,
  zone: nonEmptyId.optional()
});
export const applicationMoveUiNodeOpSchema = z.object({
  op: z.literal("moveUiNode"),
  nodeId: nonEmptyId,
  fromZone: nonEmptyId.optional(),
  toZone: nonEmptyId.optional(),
  toIndex: nonNegInt
});
export const applicationReplaceUiOpSchema = z.object({
  op: z.literal("replaceUi"),
  ui: z.looseObject({
    root: z.looseObject({
      props: z.record(z.string(), z.unknown()).optional()
    }),
    content: z.array(z.unknown()),
    zones: z.record(z.string(), z.array(z.unknown())).optional()
  })
});
export const applicationSetMetaOpSchema = z.object({
  op: z.literal("setAppMeta"),
  name: z.string().optional(),
  description: z.string().optional(),
  theme: z.object({ id: nonEmptyId }).nullable().optional(),
  presentation: z.enum(["page", "chat"]).nullable().optional(),
  recipe: z.record(z.string(), z.unknown()).nullable().optional()
});
export const applicationReplaceOpSchema = z.object({
  op: z.literal("replaceApplication"),
  document: z.looseObject({})
});

export const APPLICATION_OP_NAMES = [
  "addOperation",
  "updateOperation",
  "removeOperation",
  "addVariable",
  "updateVariable",
  "removeVariable",
  "addResource",
  "updateResource",
  "removeResource",
  "setUiRootProps",
  "upsertUiNode",
  "removeUiNode",
  "moveUiNode",
  "replaceUi",
  "setAppMeta",
  "replaceApplication"
] as const;
export type ApplicationOpName = (typeof APPLICATION_OP_NAMES)[number];

export const applicationOperationSchema = z.discriminatedUnion("op", [
  applicationAddOperationOpSchema,
  applicationUpdateOperationOpSchema,
  applicationRemoveOperationOpSchema,
  applicationAddVariableOpSchema,
  applicationUpdateVariableOpSchema,
  applicationRemoveVariableOpSchema,
  applicationAddResourceOpSchema,
  applicationUpdateResourceOpSchema,
  applicationRemoveResourceOpSchema,
  applicationSetUiRootPropsOpSchema,
  applicationUpsertUiNodeOpSchema,
  applicationRemoveUiNodeOpSchema,
  applicationMoveUiNodeOpSchema,
  applicationReplaceUiOpSchema,
  applicationSetMetaOpSchema,
  applicationReplaceOpSchema
]);
export type ApplicationOperation = z.infer<typeof applicationOperationSchema>;

export const applicationDocumentDeltaSchema = z.object({
  kind: z.literal("application"),
  operations: z
    .object({
      removed: z.array(z.string()).optional(),
      upserted: z.array(z.record(z.string(), z.unknown())).optional(),
      order: z.array(z.string()).optional()
    })
    .optional(),
  variables: z
    .object({
      removed: z.array(z.string()).optional(),
      upserted: z.array(z.record(z.string(), z.unknown())).optional(),
      order: z.array(z.string()).optional()
    })
    .optional(),
  resources: z
    .object({
      removed: z.array(z.string()).optional(),
      upserted: z.array(z.record(z.string(), z.unknown())).optional(),
      order: z.array(z.string()).optional()
    })
    .optional(),
  ui: z
    .object({
      replaced: z.boolean().optional(),
      ui: z.record(z.string(), z.unknown()).optional(),
      nodesRemoved: z.array(z.string()).optional(),
      nodesUpserted: z.array(z.record(z.string(), z.unknown())).optional(),
      rootProps: z.record(z.string(), z.unknown()).optional()
    })
    .optional(),
  meta: metaPatchDeltaSchema.optional()
});
export type ApplicationDocumentDelta = z.infer<
  typeof applicationDocumentDeltaSchema
>;

// ═══════════════════════════════════════════════════════════════════════════
// 3. JSSCRIPT (`jsscript`)
// ═══════════════════════════════════════════════════════════════════════════

export const jsScriptSetCodeOpSchema = z.object({
  op: z.literal("setCode"),
  code: z.string()
});
export const jsScriptPatchCodeRangeOpSchema = z
  .object({
    op: z.literal("patchCodeRange"),
    startOffset: nonNegInt,
    endOffset: nonNegInt,
    insertText: z.string()
  })
  .refine((v) => v.endOffset >= v.startOffset, {
    message: "endOffset must be >= startOffset"
  });
export const jsScriptSetDescriptionOpSchema = z.object({
  op: z.literal("setDescription"),
  description: z.string()
});
export const jsScriptSetTimeoutOpSchema = z.object({
  op: z.literal("setTimeoutSeconds"),
  timeoutSeconds: finiteNumber.positive().max(1800)
});
export const jsScriptSetPaletteOpSchema = z.object({
  op: z.literal("setPalette"),
  palette: jsScriptPalette.nullable()
});
export const jsScriptSetSecretsOpSchema = z.object({
  op: z.literal("setSecrets"),
  secrets: z.array(z.string())
});
export const jsScriptUpsertInputPortOpSchema = z.object({
  op: z.literal("upsertInputPort"),
  port: jsScriptPort,
  index: nonNegInt.optional()
});
export const jsScriptRemoveInputPortOpSchema = z.object({
  op: z.literal("removeInputPort"),
  name: nonEmptyId
});
export const jsScriptUpsertOutputPortOpSchema = z.object({
  op: z.literal("upsertOutputPort"),
  port: jsScriptPort,
  index: nonNegInt.optional()
});
export const jsScriptRemoveOutputPortOpSchema = z.object({
  op: z.literal("removeOutputPort"),
  name: nonEmptyId
});
export const jsScriptUpsertTestCaseOpSchema = z.object({
  op: z.literal("upsertTestCase"),
  test: jsScriptTestCase,
  index: nonNegInt.optional()
});
export const jsScriptRemoveTestCaseOpSchema = z.object({
  op: z.literal("removeTestCase"),
  name: nonEmptyId
});
export const jsScriptSetMetaOpSchema = z.object({
  op: z.literal("setJsScriptMeta"),
  name: z.string().optional(),
  description: z.string().optional(),
  timeoutSeconds: finiteNumber.positive().max(1800).optional(),
  secrets: z.array(z.string()).optional(),
  palette: jsScriptPalette.nullable().optional()
});
export const jsScriptReplaceOpSchema = z.object({
  op: z.literal("replaceJsScript"),
  document: z.looseObject({})
});

export const JSSCRIPT_OP_NAMES = [
  "setCode",
  "patchCodeRange",
  "setDescription",
  "setTimeoutSeconds",
  "setPalette",
  "setSecrets",
  "upsertInputPort",
  "removeInputPort",
  "upsertOutputPort",
  "removeOutputPort",
  "upsertTestCase",
  "removeTestCase",
  "setJsScriptMeta",
  "replaceJsScript"
] as const;
export type JsScriptOpName = (typeof JSSCRIPT_OP_NAMES)[number];

export const jsScriptOperationSchema = z.discriminatedUnion("op", [
  jsScriptSetCodeOpSchema,
  jsScriptPatchCodeRangeOpSchema,
  jsScriptSetDescriptionOpSchema,
  jsScriptSetTimeoutOpSchema,
  jsScriptSetPaletteOpSchema,
  jsScriptSetSecretsOpSchema,
  jsScriptUpsertInputPortOpSchema,
  jsScriptRemoveInputPortOpSchema,
  jsScriptUpsertOutputPortOpSchema,
  jsScriptRemoveOutputPortOpSchema,
  jsScriptUpsertTestCaseOpSchema,
  jsScriptRemoveTestCaseOpSchema,
  jsScriptSetMetaOpSchema,
  jsScriptReplaceOpSchema
]);
export type JsScriptOperation = z.infer<typeof jsScriptOperationSchema>;

export const jsScriptDocumentDeltaSchema = z.object({
  kind: z.literal("jsscript"),
  code: z
    .object({
      replaced: z.boolean().optional(),
      unifiedDiff: z.string().optional(),
      startOffset: nonNegInt.optional(),
      endOffset: nonNegInt.optional(),
      insertText: z.string().optional(),
      code: z.string().optional(),
      byteLength: nonNegInt.optional(),
      contentHash: sha256HexSchema.optional()
    })
    .optional(),
  inputs: z
    .object({
      removed: z.array(z.string()).optional(),
      upserted: z.array(jsScriptPort).optional(),
      order: z.array(z.string()).optional()
    })
    .optional(),
  outputs: z
    .object({
      removed: z.array(z.string()).optional(),
      upserted: z.array(jsScriptPort).optional(),
      order: z.array(z.string()).optional()
    })
    .optional(),
  tests: z
    .object({
      removed: z.array(z.string()).optional(),
      upserted: z.array(z.record(z.string(), z.unknown())).optional(),
      order: z.array(z.string()).optional()
    })
    .optional(),
  meta: metaPatchDeltaSchema.optional()
});
export type JsScriptDocumentDelta = z.infer<typeof jsScriptDocumentDeltaSchema>;

// ═══════════════════════════════════════════════════════════════════════════
// 4. GAME (`game` — unified 2D & 3D `draft.json` live ops)
// ═══════════════════════════════════════════════════════════════════════════

const gameTargetFields = {
  entity_id: nonEmptyId,
  scene_id: nonEmptyId.optional()
};

export const gameSetDocumentOpSchema = z.object({
  op: z.literal("set_document"),
  document: z.looseObject({})
});
export const gameAddSceneOpSchema = z.object({
  op: z.literal("add_scene"),
  scene_id: nonEmptyId,
  scene: z.looseObject({}).optional(),
  index: nonNegInt.optional()
});
export const gameUpdateSceneOpSchema = z.object({
  op: z.literal("update_scene"),
  scene_id: nonEmptyId,
  set: z.record(z.string(), z.unknown())
});
export const gameRemoveSceneOpSchema = z.object({
  op: z.literal("remove_scene"),
  scene_id: nonEmptyId
});
export const gameAddEntityOpSchema = z.object({
  op: z.literal("add_entity"),
  scene_id: nonEmptyId,
  entity: z.looseObject({ id: nonEmptyId.optional() }),
  index: nonNegInt.optional()
});
export const gameUpdateEntityOpSchema = z.object({
  op: z.literal("update_entity"),
  ...gameTargetFields,
  set: z.record(z.string(), z.unknown())
});
export const gameRemoveEntityOpSchema = z.object({
  op: z.literal("remove_entity"),
  ...gameTargetFields,
  children: z.enum(["remove", "reparent"]).default("remove")
});
export const gameDuplicateEntityOpSchema = z.object({
  op: z.literal("duplicate_entity"),
  ...gameTargetFields,
  new_id: nonEmptyId.optional(),
  offset: z
    .object({
      x: finiteNumber,
      y: finiteNumber,
      z: finiteNumber.optional()
    })
    .optional()
});
export const gameMoveEntityOpSchema = z.object({
  op: z.literal("move_entity"),
  ...gameTargetFields,
  to_index: nonNegInt
});
export const gameAddBehaviorOpSchema = z.object({
  op: z.literal("add_behavior"),
  ...gameTargetFields,
  behavior: z.record(z.string(), z.unknown()),
  index: nonNegInt.optional()
});
export const gameUpdateBehaviorOpSchema = z.object({
  op: z.literal("update_behavior"),
  ...gameTargetFields,
  index: nonNegInt,
  behavior: z.record(z.string(), z.unknown())
});
export const gameRemoveBehaviorOpSchema = z.object({
  op: z.literal("remove_behavior"),
  ...gameTargetFields,
  index: nonNegInt
});
export const gameMoveBehaviorOpSchema = z.object({
  op: z.literal("move_behavior"),
  ...gameTargetFields,
  index: nonNegInt,
  to_index: nonNegInt
});
export const gameSetScriptOpSchema = z.object({
  op: z.literal("set_script"),
  ...gameTargetFields,
  index: nonNegInt,
  source: z.string(),
  max_commands: z.number().int().optional(),
  max_tick_ms: z.number().int().optional()
});
export const gameSetScriptParamsOpSchema = z.object({
  op: z.literal("set_script_params"),
  ...gameTargetFields,
  index: nonNegInt,
  params: z.record(z.string(), z.unknown()).nullable().optional(),
  values: z.record(z.string(), z.unknown()).optional()
});
export const gameSetLightingOpSchema = z.object({
  op: z.literal("set_lighting"),
  scene_id: nonEmptyId,
  lighting: z.record(z.string(), z.unknown()).nullable()
});
export const gameAddLightOpSchema = z.object({
  op: z.literal("add_light"),
  scene_id: nonEmptyId,
  light: z.record(z.string(), z.unknown()),
  index: nonNegInt.optional()
});
export const gameUpdateLightOpSchema = z.object({
  op: z.literal("update_light"),
  scene_id: nonEmptyId,
  index: nonNegInt,
  set: z.record(z.string(), z.unknown())
});
export const gameRemoveLightOpSchema = z.object({
  op: z.literal("remove_light"),
  scene_id: nonEmptyId,
  index: nonNegInt
});
export const gameAddBackgroundOpSchema = z.object({
  op: z.literal("add_background"),
  scene_id: nonEmptyId,
  background: z.looseObject({ id: nonEmptyId }),
  index: nonNegInt.optional()
});
export const gameUpdateBackgroundOpSchema = z.object({
  op: z.literal("update_background"),
  scene_id: nonEmptyId,
  id: nonEmptyId,
  set: z.record(z.string(), z.unknown())
});
export const gameRemoveBackgroundOpSchema = z.object({
  op: z.literal("remove_background"),
  scene_id: nonEmptyId,
  id: nonEmptyId
});
export const gameMoveBackgroundOpSchema = z.object({
  op: z.literal("move_background"),
  scene_id: nonEmptyId,
  id: nonEmptyId,
  to_index: nonNegInt
});
export const gameSetEffectsOpSchema = z.object({
  op: z.literal("set_effects"),
  effects: z.array(z.record(z.string(), z.unknown())).max(8).nullable(),
  hud_effect_order: z.string().nullable().optional()
});
export const gameSetGameOpSchema = z.looseObject({
  op: z.literal("set_game"),
  entry_scene_id: nonEmptyId.optional(),
  pixels_per_unit: finiteNumber.positive().optional(),
  input_actions: z.record(z.string(), z.unknown()).optional(),
  input_bindings: z.record(z.string(), z.unknown()).nullable().optional(),
  collision_layers: z.unknown().nullable().optional()
});
export const gameSetAudioOpSchema = z.object({
  op: z.literal("set_audio"),
  mixer: z.record(z.string(), z.unknown()).nullable()
});
export const gameSetUiOpSchema = z.object({
  op: z.literal("set_ui"),
  scene_id: nonEmptyId.optional(),
  ui: z.record(z.string(), z.unknown()).nullable()
});
export const gameBindAssetOpSchema = z.object({
  op: z.literal("bind_asset"),
  slot: nonEmptyId,
  binding: z.record(z.string(), z.unknown())
});
export const gameUnbindAssetOpSchema = z.object({
  op: z.literal("unbind_asset"),
  slot: nonEmptyId
});
export const gameSetPrefabOpSchema = z.object({
  op: z.literal("set_prefab"),
  prefab_id: nonEmptyId,
  prefab: z.record(z.string(), z.unknown())
});
export const gameRemovePrefabOpSchema = z.object({
  op: z.literal("remove_prefab"),
  prefab_id: nonEmptyId
});
export const gameInstantiatePrefabOpSchema = z.object({
  op: z.literal("instantiate_prefab"),
  scene_id: nonEmptyId,
  prefab_id: nonEmptyId,
  instance_id: nonEmptyId.optional(),
  transform: z.record(z.string(), z.unknown()).optional()
});
export const gameSetPerformanceOpSchema = z.object({
  op: z.literal("set_performance"),
  performance: z.record(z.string(), z.unknown()).nullable()
});

export const GAME_OP_NAMES = [
  "set_document",
  "add_scene",
  "update_scene",
  "remove_scene",
  "add_entity",
  "update_entity",
  "remove_entity",
  "duplicate_entity",
  "move_entity",
  "add_behavior",
  "update_behavior",
  "remove_behavior",
  "move_behavior",
  "set_script",
  "set_script_params",
  "set_lighting",
  "add_light",
  "update_light",
  "remove_light",
  "add_background",
  "update_background",
  "remove_background",
  "move_background",
  "set_effects",
  "set_game",
  "set_audio",
  "set_ui",
  "bind_asset",
  "unbind_asset",
  "set_prefab",
  "remove_prefab",
  "instantiate_prefab",
  "set_performance"
] as const;
export type GameOpName = (typeof GAME_OP_NAMES)[number];

export const gameOperationSchema = z.discriminatedUnion("op", [
  gameSetDocumentOpSchema,
  gameAddSceneOpSchema,
  gameUpdateSceneOpSchema,
  gameRemoveSceneOpSchema,
  gameAddEntityOpSchema,
  gameUpdateEntityOpSchema,
  gameRemoveEntityOpSchema,
  gameDuplicateEntityOpSchema,
  gameMoveEntityOpSchema,
  gameAddBehaviorOpSchema,
  gameUpdateBehaviorOpSchema,
  gameRemoveBehaviorOpSchema,
  gameMoveBehaviorOpSchema,
  gameSetScriptOpSchema,
  gameSetScriptParamsOpSchema,
  gameSetLightingOpSchema,
  gameAddLightOpSchema,
  gameUpdateLightOpSchema,
  gameRemoveLightOpSchema,
  gameAddBackgroundOpSchema,
  gameUpdateBackgroundOpSchema,
  gameRemoveBackgroundOpSchema,
  gameMoveBackgroundOpSchema,
  gameSetEffectsOpSchema,
  gameSetGameOpSchema,
  gameSetAudioOpSchema,
  gameSetUiOpSchema,
  gameBindAssetOpSchema,
  gameUnbindAssetOpSchema,
  gameSetPrefabOpSchema,
  gameRemovePrefabOpSchema,
  gameInstantiatePrefabOpSchema,
  gameSetPerformanceOpSchema
]);
export type GameOperation = z.infer<typeof gameOperationSchema>;

export const gameDocumentDeltaSchema = z.object({
  kind: z.literal("game"),
  replaced: z.boolean().optional(),
  scenes: z
    .object({
      removed: z.array(z.string()).optional(),
      upserted: z.array(z.record(z.string(), z.unknown())).optional(),
      order: z.array(z.string()).optional()
    })
    .optional(),
  entities: z
    .object({
      sceneId: nonEmptyId.optional(),
      removed: z.array(z.string()).optional(),
      upserted: z.array(z.record(z.string(), z.unknown())).optional(),
      order: z.array(z.string()).optional()
    })
    .optional(),
  assets: z
    .object({
      removed: z.array(z.string()).optional(),
      upserted: z.record(z.string(), z.unknown()).optional()
    })
    .optional(),
  draftSha256: sha256HexSchema.optional(),
  meta: metaPatchDeltaSchema.optional()
});
export type GameDocumentDelta = z.infer<typeof gameDocumentDeltaSchema>;

// ═══════════════════════════════════════════════════════════════════════════
// 5. MODEL3D (`model3d`)
// ═══════════════════════════════════════════════════════════════════════════

export const model3dAddObjectOpSchema = z.looseObject({
  op: z.literal("add_object"),
  kind: nonEmptyId,
  id: nonEmptyId.optional(),
  name: z.string().optional(),
  position: vec3Schema.optional(),
  rotation: vec3Schema.optional(),
  scale: vec3Schema.optional(),
  color: z.string().optional(),
  visible: z.boolean().optional()
});
export const model3dAddModelOpSchema = z.object({
  op: z.literal("add_model"),
  model: nonEmptyId,
  id: nonEmptyId.optional(),
  name: z.string().optional(),
  position: vec3Schema.optional(),
  height: finiteNumber.positive().optional()
});
export const model3dDeleteObjectOpSchema = z.object({
  op: z.literal("delete_object"),
  target: nonEmptyId
});
export const model3dSetTransformOpSchema = z.object({
  op: z.literal("set_transform"),
  target: nonEmptyId,
  position: vec3Schema.optional(),
  rotation: vec3Schema.optional(),
  scale: vec3Schema.optional()
});
export const model3dSetVisibilityOpSchema = z.object({
  op: z.literal("set_visibility"),
  target: nonEmptyId,
  visible: z.boolean()
});
export const model3dRenameObjectOpSchema = z.object({
  op: z.literal("rename_object"),
  target: nonEmptyId,
  name: nonEmptyId
});
export const model3dSetMaterialColorOpSchema = z.object({
  op: z.literal("set_material_color"),
  target: nonEmptyId,
  color: nonEmptyId
});
export const model3dSelectObjectOpSchema = z.object({
  op: z.literal("select_object"),
  target: nonEmptyId.nullable()
});
export const model3dSetFigureOpSchema = z.looseObject({
  op: z.literal("set_figure"),
  target: nonEmptyId,
  body: z.string().optional(),
  pose: z.string().optional(),
  height: finiteNumber.positive().optional()
});
export const model3dPoseFigureAimSchema = z
  .object({
    leftArm: vec3Schema.optional(),
    rightArm: vec3Schema.optional()
  })
  .strict();

export const model3dPoseFigureOpSchema = z.looseObject({
  op: z.literal("pose_figure"),
  target: nonEmptyId,
  reset: z.boolean().optional(),
  bones: z.record(nonEmptyId, vec3Schema).optional(),
  lookAt: vec3Schema.optional(),
  aim: model3dPoseFigureAimSchema.optional(),
  joints: z.record(z.string(), z.unknown()).optional()
});
export const model3dKeyFigurePoseOpSchema = z.looseObject({
  op: z.literal("key_figure_pose"),
  target: nonEmptyId,
  atMs: finiteNumber.nonnegative().optional(),
  pose: z.string().optional(),
  clear: z.boolean().optional(),
  bones: z.record(nonEmptyId, vec3Schema).optional(),
  lookAt: vec3Schema.optional(),
  aim: model3dPoseFigureAimSchema.optional(),
  joints: z.record(z.string(), z.unknown()).optional()
});
export const model3dSetCameraOpSchema = z.looseObject({
  op: z.literal("set_camera"),
  target: nonEmptyId,
  position: vec3Schema.optional(),
  lookAt: vec3Schema.optional(),
  fov: finiteNumber.positive().optional()
});
export const model3dReplaceSceneOpSchema = z.object({
  op: z.literal("replace_scene"),
  scene: z.looseObject({})
});

export const MODEL3D_OP_NAMES = [
  "add_object",
  "add_model",
  "delete_object",
  "set_transform",
  "set_visibility",
  "rename_object",
  "set_material_color",
  "select_object",
  "set_figure",
  "pose_figure",
  "key_figure_pose",
  "set_camera",
  "replace_scene"
] as const;
export type Model3dOpName = (typeof MODEL3D_OP_NAMES)[number];

export const model3dOperationSchema = z.discriminatedUnion("op", [
  model3dAddObjectOpSchema,
  model3dAddModelOpSchema,
  model3dDeleteObjectOpSchema,
  model3dSetTransformOpSchema,
  model3dSetVisibilityOpSchema,
  model3dRenameObjectOpSchema,
  model3dSetMaterialColorOpSchema,
  model3dSelectObjectOpSchema,
  model3dSetFigureOpSchema,
  model3dPoseFigureOpSchema,
  model3dKeyFigurePoseOpSchema,
  model3dSetCameraOpSchema,
  model3dReplaceSceneOpSchema
]);
export type Model3dOperation = z.infer<typeof model3dOperationSchema>;

export const model3dDocumentDeltaSchema = z.object({
  kind: z.literal("model3d"),
  objects: z
    .object({
      removed: z.array(z.string()).optional(),
      upserted: z.array(z.record(z.string(), z.unknown())).optional(),
      order: z.array(z.string()).optional()
    })
    .optional(),
  selectedTarget: z.string().nullable().optional(),
  blobSha256: sha256HexSchema.optional(),
  meta: metaPatchDeltaSchema.optional()
});
export type Model3dDocumentDelta = z.infer<typeof model3dDocumentDeltaSchema>;

// ═══════════════════════════════════════════════════════════════════════════
// 6. TEXT-DOCUMENT (`text-document`)
// ═══════════════════════════════════════════════════════════════════════════

export const textDocumentReplaceRangeOpSchema = z
  .object({
    op: z.literal("replaceRange"),
    startOffset: nonNegInt,
    endOffset: nonNegInt,
    insertText: z.string()
  })
  .refine((v) => v.endOffset >= v.startOffset, {
    message: "endOffset must be >= startOffset"
  });
export const textDocumentReplaceLinesOpSchema = z
  .object({
    op: z.literal("replaceLines"),
    startLine: nonNegInt,
    endLine: nonNegInt,
    lines: z.array(z.string())
  })
  .refine((v) => v.endLine >= v.startLine, {
    message: "endLine must be >= startLine"
  });
export const textDocumentInsertTextOpSchema = z.object({
  op: z.literal("insertText"),
  offset: nonNegInt,
  text: z.string()
});
export const textDocumentDeleteRangeOpSchema = z
  .object({
    op: z.literal("deleteRange"),
    startOffset: nonNegInt,
    endOffset: nonNegInt
  })
  .refine((v) => v.endOffset >= v.startOffset, {
    message: "endOffset must be >= startOffset"
  });
export const textDocumentApplyUnifiedDiffOpSchema = z.object({
  op: z.literal("applyUnifiedDiff"),
  diff: z.string()
});
export const textDocumentReplaceTextOpSchema = z.object({
  op: z.literal("replaceText"),
  text: z.string()
});

export const TEXT_DOCUMENT_OP_NAMES = [
  "replaceRange",
  "replaceLines",
  "insertText",
  "deleteRange",
  "applyUnifiedDiff",
  "replaceText"
] as const;
export type TextDocumentOpName = (typeof TEXT_DOCUMENT_OP_NAMES)[number];

export const textDocumentOperationSchema = z.discriminatedUnion("op", [
  textDocumentReplaceRangeOpSchema,
  textDocumentReplaceLinesOpSchema,
  textDocumentInsertTextOpSchema,
  textDocumentDeleteRangeOpSchema,
  textDocumentApplyUnifiedDiffOpSchema,
  textDocumentReplaceTextOpSchema
]);
export type TextDocumentOperation = z.infer<typeof textDocumentOperationSchema>;

export const textDocumentEditDeltaSchema = z.object({
  startOffset: nonNegInt,
  endOffset: nonNegInt,
  insertText: z.string()
});

export const textDocumentDeltaSchema = z.object({
  kind: z.literal("text-document"),
  replaced: z.boolean().optional(),
  unifiedDiff: z.string().optional(),
  edits: z.array(textDocumentEditDeltaSchema).optional(),
  lineCount: nonNegInt.optional(),
  byteLength: nonNegInt.optional(),
  contentHash: sha256HexSchema.optional()
});
export type TextDocumentDelta = z.infer<typeof textDocumentDeltaSchema>;

// ── Combined Discriminated Delta Union ──────────────────────────────────────

export const extraDocumentDeltaSchema = z.discriminatedUnion("kind", [
  sketchDocumentDeltaSchema,
  applicationDocumentDeltaSchema,
  jsScriptDocumentDeltaSchema,
  gameDocumentDeltaSchema,
  model3dDocumentDeltaSchema,
  textDocumentDeltaSchema
]);
export type ExtraDocumentDelta = z.infer<typeof extraDocumentDeltaSchema>;
