import { describe, expect, it } from "vitest";
import {
  APPLICATION_OP_NAMES,
  EXTRA_DOCUMENT_KINDS,
  GAME_OP_NAMES,
  JSSCRIPT_OP_NAMES,
  MODEL3D_OP_NAMES,
  SKETCH_LAYER_BLOB_REF_PATTERN,
  SKETCH_OP_NAMES,
  TEXT_DOCUMENT_OP_NAMES,
  applicationDocumentDeltaSchema,
  applicationOperationSchema,
  extraDocumentDeltaSchema,
  gameDocumentDeltaSchema,
  gameOperationSchema,
  jsScriptDocumentDeltaSchema,
  jsScriptOperationSchema,
  model3dDocumentDeltaSchema,
  model3dOperationSchema,
  sketchDocumentDeltaSchema,
  sketchOperationSchema,
  textDocumentDeltaSchema,
  textDocumentOperationSchema
} from "../src/document-ops/index.js";

const VALID_SHA = "a".repeat(64);
const VALID_LAYER_REF = `ntlayer:${VALID_SHA}`;

describe("Phase 5 extra document op & delta schemas", () => {
  it("lists all six canonical Phase 5 document kinds", () => {
    expect(EXTRA_DOCUMENT_KINDS).toEqual([
      "image_document",
      "application",
      "jsscript",
      "game",
      "model3d",
      "text-document"
    ]);
  });

  describe("sketch (`image_document`)", () => {
    it("parses every canonical sketch op and narrows on 'op'", () => {
      const samples = [
        {
          op: "addLayer",
          layer: { name: "Paint", type: "raster", blobRef: VALID_LAYER_REF },
          index: 0
        },
        { op: "removeLayer", layerId: "l1", cascadeChildren: false },
        { op: "updateLayer", layerId: "l1", patch: { name: "Renamed", locked: true } },
        { op: "setLayerVisibility", layerId: "l1", visible: false },
        { op: "setLayerOpacity", layerId: "l1", opacity: 0.75 },
        { op: "setLayerBlendMode", layerId: "l1", blendMode: "multiply" },
        { op: "setLayerTransform", layerId: "l1", transform: { x: 10, y: 20, rotation: 15 } },
        {
          op: "setLayerBlobRef",
          layerId: "l1",
          blobRef: VALID_LAYER_REF,
          contentBounds: { x: 0, y: 0, width: 64, height: 64 }
        },
        { op: "reorderLayers", orderedLayerIds: ["l2", "l1"] },
        { op: "moveLayer", layerId: "l1", parentId: null, index: 1 },
        { op: "setActiveLayer", layerId: "l1" },
        { op: "setMaskLayer", layerId: null },
        { op: "setCanvas", width: 1920, height: 1080, backgroundColor: "#000000" },
        { op: "upsertLayerBinding", binding: { layerId: "l1", status: "draft" } },
        { op: "removeLayerBinding", layerId: "l1" },
        { op: "setSketchSetup", setup: { stage: "look", brief: "sunset" } },
        { op: "replaceSketch", document: { sketch: { layers: [] } } }
      ];

      const parsedOps = samples.map((sample) => sketchOperationSchema.parse(sample).op);
      expect(parsedOps).toEqual([...SKETCH_OP_NAMES]);
    });

    it("rejects invalid ntlayer blob refs and out-of-range opacity", () => {
      expect(SKETCH_LAYER_BLOB_REF_PATTERN.test(VALID_LAYER_REF)).toBe(true);
      expect(SKETCH_LAYER_BLOB_REF_PATTERN.test("data:image/png;base64,AAAA")).toBe(false);
      expect(
        sketchOperationSchema.safeParse({
          op: "setLayerBlobRef",
          layerId: "l1",
          blobRef: "data:image/png;base64,AAAA"
        }).success
      ).toBe(false);
      expect(
        sketchOperationSchema.safeParse({
          op: "setLayerOpacity",
          layerId: "l1",
          opacity: 1.5
        }).success
      ).toBe(false);
    });

    it("parses sketchDocumentDeltaSchema and extraDocumentDeltaSchema", () => {
      const delta = sketchDocumentDeltaSchema.parse({
        kind: "image_document",
        layers: { removed: ["l0"], upserted: [{ id: "l1" }], order: ["l1"] },
        bindings: { removed: ["l0"], upserted: [{ layerId: "l1" }], order: ["l1"] },
        canvas: { width: 512, height: 512, unset: ["backgroundColor"] }
      });
      expect(extraDocumentDeltaSchema.parse(delta)).toEqual(delta);

      const replacedCanvasDelta = sketchDocumentDeltaSchema.parse({
        kind: "image_document",
        canvas: { replaced: true, canvas: { width: 800, height: 600 } }
      });
      expect(extraDocumentDeltaSchema.parse(replacedCanvasDelta)).toEqual(replacedCanvasDelta);

      const removedCanvasDelta = sketchDocumentDeltaSchema.parse({
        kind: "image_document",
        canvas: { replaced: true, canvas: null }
      });
      expect(extraDocumentDeltaSchema.parse(removedCanvasDelta)).toEqual(removedCanvasDelta);
    });
  });

  describe("application", () => {
    it("parses every canonical application op", () => {
      const samples = [
        { op: "addOperation", operation: { workflowId: "wf1", name: "Run" } },
        { op: "updateOperation", operationId: "op1", patch: { name: "Run 2" } },
        { op: "removeOperation", operationId: "op1" },
        { op: "addVariable", variable: { name: "prompt", scope: "user", persist: true } },
        { op: "updateVariable", variableId: "v1", patch: { default: "hello" } },
        { op: "removeVariable", variableId: "v1" },
        { op: "addResource", resource: { kind: "asset", scope: { projectId: "p1" } } },
        { op: "updateResource", resourceId: "r1", patch: { name: "Gallery" } },
        { op: "removeResource", resourceId: "r1" },
        { op: "setUiRootProps", props: { title: "Demo App" } },
        { op: "upsertUiNode", node: { type: "Button", props: { id: "btn1", label: "Go" } } },
        { op: "removeUiNode", nodeId: "btn1" },
        { op: "moveUiNode", nodeId: "btn1", toIndex: 0 },
        { op: "replaceUi", ui: { root: { props: {} }, content: [] } },
        { op: "setAppMeta", name: "My App", presentation: "chat", theme: { id: "dark" } },
        { op: "replaceApplication", document: { schemaVersion: 1, ui: { root: {}, content: [] } } }
      ];

      const parsedOps = samples.map((sample) => applicationOperationSchema.parse(sample).op);
      expect(parsedOps).toEqual([...APPLICATION_OP_NAMES]);
    });

    it("parses applicationDocumentDeltaSchema", () => {
      const delta = applicationDocumentDeltaSchema.parse({
        kind: "application",
        operations: { removed: ["op1"], upserted: [{ id: "op2" }], order: ["op2"] },
        variables: { order: ["v1"] },
        resources: { order: ["r1"] },
        ui: {
          replaced: true,
          ui: { root: { props: { title: "App" } }, content: [] },
          nodesUpserted: [{ type: "Button", props: { id: "btn1" } }]
        }
      });
      expect(extraDocumentDeltaSchema.parse(delta)).toEqual(delta);
    });
  });

  describe("jsscript", () => {
    it("parses every canonical jsscript op", () => {
      const samples = [
        { op: "setCode", code: "output('out', inputs.x);" },
        { op: "patchCodeRange", startOffset: 0, endOffset: 5, insertText: "const " },
        { op: "setDescription", description: "Transforms strings" },
        { op: "setTimeoutSeconds", timeoutSeconds: 45 },
        { op: "setPalette", palette: { category: "Text" } },
        { op: "setSecrets", secrets: ["API_KEY"] },
        { op: "upsertInputPort", port: { name: "x", type: "str" } },
        { op: "removeInputPort", name: "x" },
        { op: "upsertOutputPort", port: { name: "out", type: "str" } },
        { op: "removeOutputPort", name: "out" },
        { op: "upsertTestCase", test: { name: "basic", inputs: { x: "hi" } } },
        { op: "removeTestCase", name: "basic" },
        { op: "setJsScriptMeta", name: "Upper", timeoutSeconds: 60 },
        { op: "replaceJsScript", document: { schemaVersion: 1, code: "" } }
      ];

      const parsedOps = samples.map((sample) => jsScriptOperationSchema.parse(sample).op);
      expect(parsedOps).toEqual([...JSSCRIPT_OP_NAMES]);
    });

    it("rejects inverted code ranges and invalid timeout", () => {
      expect(
        jsScriptOperationSchema.safeParse({
          op: "patchCodeRange",
          startOffset: 10,
          endOffset: 4,
          insertText: "x"
        }).success
      ).toBe(false);
      expect(
        jsScriptOperationSchema.safeParse({
          op: "setTimeoutSeconds",
          timeoutSeconds: 0
        }).success
      ).toBe(false);
    });

    it("parses jsScriptDocumentDeltaSchema", () => {
      const delta = jsScriptDocumentDeltaSchema.parse({
        kind: "jsscript",
        code: {
          replaced: true,
          unifiedDiff: "@@ -1,1 +1,1 @@\n-a\n+b\n",
          startOffset: 0,
          endOffset: 2,
          insertText: "ok",
          code: "ok",
          byteLength: 2,
          contentHash: VALID_SHA
        },
        inputs: { upserted: [{ name: "x", type: "str" }], order: ["x"] },
        outputs: { order: ["out"] },
        tests: { order: ["basic"] }
      });
      expect(extraDocumentDeltaSchema.parse(delta)).toEqual(delta);
    });
  });

  describe("game", () => {
    it("parses every canonical game op", () => {
      const samples = [
        { op: "set_document", document: { scenes: [] } },
        { op: "add_scene", scene_id: "main", scene: { name: "Main" } },
        { op: "update_scene", scene_id: "main", set: { name: "Level 1" } },
        { op: "remove_scene", scene_id: "main" },
        { op: "add_entity", scene_id: "main", entity: { id: "hero" } },
        { op: "update_entity", entity_id: "hero", set: { name: "Player" } },
        { op: "remove_entity", entity_id: "hero", children: "reparent" },
        { op: "duplicate_entity", entity_id: "hero", new_id: "hero2", offset: { x: 1, y: 2 } },
        { op: "move_entity", entity_id: "hero", to_index: 0 },
        { op: "add_behavior", entity_id: "hero", behavior: { kind: "script", source: "" } },
        { op: "update_behavior", entity_id: "hero", index: 0, behavior: { enabled: true } },
        { op: "remove_behavior", entity_id: "hero", index: 0 },
        { op: "move_behavior", entity_id: "hero", index: 0, to_index: 1 },
        { op: "set_script", entity_id: "hero", index: 0, source: "return {}" },
        { op: "set_script_params", entity_id: "hero", index: 0, values: { speed: 5 } },
        { op: "set_lighting", scene_id: "main", lighting: { ambient: "#222" } },
        { op: "add_light", scene_id: "main", light: { intensity: 1 } },
        { op: "update_light", scene_id: "main", index: 0, set: { intensity: 2 } },
        { op: "remove_light", scene_id: "main", index: 0 },
        { op: "add_background", scene_id: "main", background: { id: "sky" } },
        { op: "update_background", scene_id: "main", id: "sky", set: { speed: 0.2 } },
        { op: "remove_background", scene_id: "main", id: "sky" },
        { op: "move_background", scene_id: "main", id: "sky", to_index: 0 },
        { op: "set_effects", effects: [{ type: "bloom" }] },
        { op: "set_game", entry_scene_id: "main", pixels_per_unit: 32 },
        { op: "set_audio", mixer: { master: 0.8 } },
        { op: "set_ui", ui: { root: {} } },
        { op: "bind_asset", slot: "heroSprite", binding: { assetId: "a1" } },
        { op: "unbind_asset", slot: "heroSprite" },
        { op: "set_prefab", prefab_id: "crate", prefab: { name: "Crate" } },
        { op: "remove_prefab", prefab_id: "crate" },
        { op: "instantiate_prefab", scene_id: "main", prefab_id: "crate" },
        { op: "set_performance", performance: { targetFps: 60 } }
      ];

      const parsedOps = samples.map((sample) => gameOperationSchema.parse(sample).op);
      expect(parsedOps).toEqual([...GAME_OP_NAMES]);
    });

    it("parses gameDocumentDeltaSchema", () => {
      const delta = gameDocumentDeltaSchema.parse({
        kind: "game",
        entities: { sceneId: "main", upserted: [{ id: "hero" }] },
        draftSha256: VALID_SHA
      });
      expect(extraDocumentDeltaSchema.parse(delta)).toEqual(delta);
    });
  });

  describe("model3d", () => {
    it("parses every canonical model3d op", () => {
      const samples = [
        { op: "add_object", kind: "box", name: "Crate", position: [0, 1, 0] },
        { op: "add_model", model: "asset://123", name: "Chair", height: 1.2 },
        { op: "delete_object", target: "Crate" },
        { op: "set_transform", target: "Crate", position: [1, 2, 3], scale: [1, 1, 1] },
        { op: "set_visibility", target: "Crate", visible: false },
        { op: "rename_object", target: "Crate", name: "Box" },
        { op: "set_material_color", target: "Box", color: "#ff5500" },
        { op: "select_object", target: "Box" },
        { op: "set_figure", target: "Hero", body: "adult", pose: "stand", height: 1.75 },
        { op: "pose_figure", target: "Hero", reset: false, joints: { neck: [0, 10, 0] } },
        { op: "key_figure_pose", target: "Hero", atMs: 500, pose: "wave" },
        { op: "set_camera", target: "Cam1", position: [0, 2, 5], fov: 50 },
        { op: "replace_scene", scene: { objects: [] } }
      ];

      const parsedOps = samples.map((sample) => model3dOperationSchema.parse(sample).op);
      expect(parsedOps).toEqual([...MODEL3D_OP_NAMES]);
    });

    it("parses canonical bones, lookAt, aim on pose_figure and key_figure_pose", () => {
      expect(
        model3dOperationSchema.parse({
          op: "pose_figure",
          target: "Hero",
          bones: { rightUpperArm: [0, 90, 0] },
          lookAt: [3, 1.7, 5],
          aim: { leftArm: [0, 1.2, 2], rightArm: [1, 1.4, 3] }
        }).op
      ).toBe("pose_figure");

      expect(
        model3dOperationSchema.parse({
          op: "key_figure_pose",
          target: "Hero",
          atMs: 500,
          pose: "wave",
          bones: { neck: [0, 15, 0] },
          lookAt: [2, 1.6, 3],
          aim: { rightArm: [0, 1.4, 4] }
        }).op
      ).toBe("key_figure_pose");

      expect(
        model3dOperationSchema.parse({
          op: "key_figure_pose",
          target: "Hero",
          clear: true
        }).op
      ).toBe("key_figure_pose");

      expect(
        model3dOperationSchema.safeParse({
          op: "pose_figure",
          target: "Hero",
          aim: { leftHand: [0, 0, 0] }
        }).success
      ).toBe(false);

      expect(
        model3dOperationSchema.safeParse({
          op: "pose_figure",
          target: "Hero",
          bones: { "": [0, 0, 0] }
        }).success
      ).toBe(false);
    });

    it("parses model3dDocumentDeltaSchema", () => {
      const delta = model3dDocumentDeltaSchema.parse({
        kind: "model3d",
        objects: { upserted: [{ id: "o1" }], order: ["o1"] },
        blobSha256: VALID_SHA
      });
      expect(extraDocumentDeltaSchema.parse(delta)).toEqual(delta);
    });
  });

  describe("text-document", () => {
    it("parses every canonical text-document op", () => {
      const samples = [
        { op: "replaceRange", startOffset: 0, endOffset: 5, insertText: "Hello" },
        { op: "replaceLines", startLine: 0, endLine: 1, lines: ["# Title"] },
        { op: "insertText", offset: 5, text: " world" },
        { op: "deleteRange", startOffset: 0, endOffset: 5 },
        { op: "applyUnifiedDiff", diff: "@@ -1,1 +1,1 @@\n-old\n+new\n" },
        { op: "replaceText", text: "Fresh content\n" }
      ];

      const parsedOps = samples.map((sample) => textDocumentOperationSchema.parse(sample).op);
      expect(parsedOps).toEqual([...TEXT_DOCUMENT_OP_NAMES]);
    });

    it("rejects inverted offsets and line ranges", () => {
      expect(
        textDocumentOperationSchema.safeParse({
          op: "replaceRange",
          startOffset: 5,
          endOffset: 2,
          insertText: "x"
        }).success
      ).toBe(false);
      expect(
        textDocumentOperationSchema.safeParse({
          op: "replaceLines",
          startLine: 3,
          endLine: 1,
          lines: []
        }).success
      ).toBe(false);
      expect(
        textDocumentOperationSchema.safeParse({
          op: "deleteRange",
          startOffset: 8,
          endOffset: 4
        }).success
      ).toBe(false);
    });

    it("parses textDocumentDeltaSchema", () => {
      const delta = textDocumentDeltaSchema.parse({
        kind: "text-document",
        unifiedDiff: "@@ -1,1 +1,1 @@\n-a\n+b\n",
        lineCount: 1,
        byteLength: 2,
        contentHash: VALID_SHA
      });
      expect(extraDocumentDeltaSchema.parse(delta)).toEqual(delta);
    });
  });
});
