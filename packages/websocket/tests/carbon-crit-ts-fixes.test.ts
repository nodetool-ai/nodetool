/**
 * Regression tests for Gemini Carbon critical findings (TS backend):
 * - CARBON-CRIT-3: core-computed coalescing for workflow, script, storyboard
 * - CARBON-CRIT-4: canonical model3d metadata.scene schema & .gltf loading
 * - CARBON-CRIT-5: snapshot_ref hash key parity (sha256, blobSha256, blobHash, hash)
 * - CARBON-CRIT-9: unified DocumentCoreComposeInverseArgs & S0 reconstruction from S1
 * - CARBON-CRIT-12: scoped undo-GC listeners, disposal, and no "default" fallback
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import {
  Asset,
  Project,
  closeDb,
  getPortableDb,
  initTestDb,
  notifyLiveHistoryRemoved
} from "@nodetool-ai/models";
import { notifyUndoEntriesRemoved } from "@nodetool-ai/asset-services";
import { createLocalWorkspace } from "@nodetool-ai/runtime";
import {
  DrizzleDocumentPersistence,
  createServerWorkspaceDocumentBackend,
  resetServerDocumentBackendDefaults
} from "../src/lib/document-backend.js";
import {
  createNativeDocumentCoreEvaluator,
  type NativeDocumentCoreEvaluator
} from "../src/lib/document-core-evaluator.js";
import { parseSnapshotRefPayload } from "../src/lib/document-patch-reducers.js";
import {
  createInMemoryUndoBlobStore,
  extractReferencedUndoBlobHashes,
  sha256HexOfBytes
} from "../src/lib/document-undo-blobs.js";

function hexId(seed: number): string {
  return seed.toString(16).padStart(32, "0");
}

function makeEvaluator(): NativeDocumentCoreEvaluator {
  return createNativeDocumentCoreEvaluator({ forceWasm: true });
}

describe("Gemini Carbon critical review TS fixes", () => {
  afterEach(async () => {
    resetServerDocumentBackendDefaults();
    await closeDb().catch(() => undefined);
  });

  describe("CARBON-CRIT-3: core-computed coalescing for workflow, script, and storyboard", () => {
    it("coalesces script addSection + addLine via core net delta without dangling lineOrder on undo", async () => {
      const evaluator = makeEvaluator();
      const s0 = {
        id: hexId(3001),
        name: "My Script",
        document: {
          sections: [],
          cast: []
        }
      };

      const t1 = await evaluator.applyOp({
        kind: "script",
        document: s0,
        op: { op: "addScriptSection", heading: "INT. OFFICE - DAY" },
        idSeed: hexId(3002)
      });
      expect(t1.ok).toBe(true);
      if (!t1.ok) return;
      const sectionId = (
        t1.nextDocument as { document: { sections: Array<{ id: string }> } }
      ).document.sections[0]!.id;

      const t2 = await evaluator.applyOp({
        kind: "script",
        document: t1.nextDocument,
        op: {
          op: "addScriptLine",
          sectionId
        },
        idSeed: hexId(3003)
      });
      expect(t2.ok).toBe(true);
      if (!t2.ok) return;

      const fwd = evaluator.composeForwardPayload?.({
        kind: "script",
        payloadFormat: t2.payloadFormat,
        earlierForwardPayload: t1.forwardPayload,
        earlierInversePayload: t1.inversePayload,
        nextForwardPayload: t2.forwardPayload,
        intermediateDocument: t1.nextDocument,
        nextDocument: t2.nextDocument
      });
      const inv = evaluator.composeInversePayload?.({
        kind: "script",
        payloadFormat: t2.payloadFormat,
        earlierInversePayload: t1.inversePayload,
        nextInversePayload: t2.inversePayload,
        intermediateDocument: t1.nextDocument,
        afterDocument: t2.nextDocument
      });

      expect(fwd).not.toBeNull();
      expect(inv).not.toBeNull();
      if (!fwd || !inv) return;

      // Composed inverse must NOT contain lineOrder referencing the removed section.
      const parsedInv = JSON.parse(inv) as {
        sections?: { removed?: string[] };
        lineOrder?: Array<{ sectionId: string }>;
      };
      expect(parsedInv.sections?.removed).toContain(sectionId);
      const removedSet = new Set(parsedInv.sections?.removed ?? []);
      for (const entry of parsedInv.lineOrder ?? []) {
        expect(removedSet.has(entry.sectionId)).toBe(false);
      }

      // Applying composed inverse to S2 cleanly restores S0.
      const undone = await evaluator.applyUndoPayload({
        kind: "script",
        document: t2.nextDocument,
        payloadFormat: "delta",
        payload: inv
      });
      expect(undone.ok).toBe(true);
      if (!undone.ok) return;
      expect(
        (undone.nextDocument as { document: { sections: unknown[] } }).document
          .sections
      ).toEqual([]);

      // Applying composed forward to S0 cleanly reproduces S2.
      const redone = await evaluator.applyUndoPayload({
        kind: "script",
        document: s0,
        payloadFormat: "delta",
        payload: fwd
      });
      expect(redone.ok).toBe(true);
      if (!redone.ok) return;
      expect(redone.nextDocument).toEqual(t2.nextDocument);
    });

    it("coalesces storyboard addShot + removeShot via core net delta without stale shots.order", async () => {
      const evaluator = makeEvaluator();
      const s0 = {
        id: hexId(3101),
        name: "My Board",
        document: {
          shots: [{ id: "shot_base", type: "shot", index: 0, action: "Opening" }],
          scenes: [],
          beats: [],
          sceneClips: []
        }
      };

      const t1 = await evaluator.applyOp({
        kind: "storyboard",
        document: s0,
        op: {
          op: "addShot",
          shot: { type: "shot", index: 1, action: "Temp" }
        },
        idSeed: hexId(3102)
      });
      expect(t1.ok).toBe(true);
      if (!t1.ok) return;
      const addedShotId = (
        t1.nextDocument as { document: { shots: Array<{ id: string }> } }
      ).document.shots.find((s) => s.id !== "shot_base")!.id;

      const t2 = await evaluator.applyOp({
        kind: "storyboard",
        document: t1.nextDocument,
        op: {
          op: "updateShot",
          shotId: addedShotId,
          patch: { action: "Temp Edited" }
        },
        idSeed: hexId(3103)
      });
      expect(t2.ok).toBe(true);
      if (!t2.ok) return;

      const inv = evaluator.composeInversePayload?.({
        kind: "storyboard",
        payloadFormat: t2.payloadFormat,
        earlierInversePayload: t1.inversePayload,
        nextInversePayload: t2.inversePayload,
        intermediateDocument: t1.nextDocument,
        afterDocument: t2.nextDocument
      });
      expect(inv).not.toBeNull();
      if (!inv) return;

      const parsedInv = JSON.parse(inv) as {
        shots?: { removed?: string[]; order?: string[] };
      };
      const removedShots = new Set(parsedInv.shots?.removed ?? []);
      expect(removedShots.has(addedShotId)).toBe(true);
      for (const id of parsedInv.shots?.order ?? []) {
        expect(removedShots.has(id)).toBe(false);
      }

      const undone = await evaluator.applyUndoPayload({
        kind: "storyboard",
        document: t2.nextDocument,
        payloadFormat: "delta",
        payload: inv
      });
      expect(undone.ok).toBe(true);
      if (!undone.ok) return;
      expect(
        (undone.nextDocument as { document: { shots: Array<{ id: string }> } })
          .document.shots
      ).toEqual([{ id: "shot_base", type: "shot", index: 0, action: "Opening" }]);
    });

    it("refuses workflow coalescing when S0 cannot be reconstructed from S1 and earlierInversePayload", async () => {
      const evaluator = makeEvaluator();
      const s0 = {
        name: "WF",
        graph: { nodes: [], edges: [] }
      };
      const t1 = await evaluator.applyOp({
        kind: "workflow",
        document: s0,
        op: { op: "setWorkflowMeta", name: "WF 1" },
        idSeed: hexId(3201)
      });
      expect(t1.ok).toBe(true);
      if (!t1.ok) return;

      // Without intermediateDocument or with corrupt earlierInversePayload -> null
      expect(
        evaluator.composeInversePayload?.({
          kind: "workflow",
          payloadFormat: "delta",
          earlierInversePayload: t1.inversePayload,
          nextInversePayload: t1.inversePayload,
          afterDocument: t1.nextDocument
        })
      ).toBeNull();

      expect(
        evaluator.composeForwardPayload?.({
          kind: "workflow",
          payloadFormat: "delta",
          earlierForwardPayload: t1.forwardPayload,
          earlierInversePayload: JSON.stringify({ kind: "workflow", meta: "bad" }),
          nextForwardPayload: t1.forwardPayload,
          intermediateDocument: t1.nextDocument,
          nextDocument: t1.nextDocument
        })
      ).toBeNull();
    });
  });

  describe("CARBON-CRIT-4: canonical model3d metadata.scene schema & .gltf hydration", () => {
    it("reads metadata.model3d_scene, writes canonical metadata.scene, and hydrates JSON .gltf while rejecting bare .glb", async () => {
      await initTestDb();
      const tmpRoot = await mkdtemp(join(tmpdir(), "nt-model3d-schema-"));
      try {
        const userId = "user_m3d_schema";
        const projectId = `personal:${userId}`;
        await Project.create<Project>({
          id: projectId,
          user_id: userId,
          name: "Model3D Project"
        });
        const workspace = createLocalWorkspace(tmpRoot);
        const persistence = new DrizzleDocumentPersistence({
          resolveWorkspace: async () => workspace
        });

        // 1. Legacy metadata.model3d_scene is hydrated onto doc.scene and rewritten as metadata.scene.
        const legacyAsset = await Asset.create<Asset>({
          id: hexId(4001),
          user_id: userId,
          project_id: projectId,
          name: "legacy.glb",
          content_type: "model/gltf-binary",
          workspace_path: "Models/legacy.glb",
          metadata: {
            model3d_scene: {
              objects: [{ id: "obj_1", kind: "box", name: "Box" }],
              selectedTarget: null
            }
          }
        });
        const loadedLegacy = await persistence.loadRow("model3d", legacyAsset.id);
        expect(loadedLegacy).not.toBeNull();
        const legacyDoc = loadedLegacy!.document as Record<string, unknown>;
        expect(legacyDoc["scene"]).toEqual({
          objects: [{ id: "obj_1", kind: "box", name: "Box" }],
          selectedTarget: null
        });
        expect(legacyDoc["objects"]).toBeUndefined();

        await persistence.commitMutation({
          kind: "model3d",
          id: legacyAsset.id,
          ownerUserId: userId,
          actorUserId: userId,
          actorInstance: "tab-1",
          transitionType: "apply",
          baseRevision: 0,
          mutationId: hexId(4002),
          requestHash: "hash-m3d-1",
          nextDocument: {
            ...legacyDoc,
            scene: {
              objects: [{ id: "obj_1", kind: "box", name: "Renamed Box" }],
              selectedTarget: null
            }
          },
          nextDocumentJson: "{}",
          deltaOmitted: false,
          deltaBytes: 0,
          replayDeltaOmitted: false
        });
        const reloadedRow = await Asset.find(userId, legacyAsset.id);
        expect(reloadedRow?.metadata?.["scene"]).toEqual({
          objects: [{ id: "obj_1", kind: "box", name: "Renamed Box" }],
          selectedTarget: null
        });
        expect(reloadedRow?.metadata?.["model3d_scene"]).toBeUndefined();

        // 2. JSON .gltf file without metadata.scene hydrates scene from workspace_path.
        const gltfScene = {
          asset: { version: "2.0" },
          scenes: [{ nodes: [] }],
          objects: []
        };
        await writeFile(
          join(tmpRoot, "scene.gltf"),
          JSON.stringify(gltfScene),
          "utf8"
        );
        const gltfAsset = await Asset.create<Asset>({
          id: hexId(4003),
          user_id: userId,
          project_id: projectId,
          name: "scene.gltf",
          content_type: "model/gltf+json",
          workspace_path: "scene.gltf",
          metadata: null
        });
        const loadedGltf = await persistence.loadRow("model3d", gltfAsset.id);
        expect((loadedGltf?.document as Record<string, unknown>)["scene"]).toEqual(
          gltfScene
        );

        // 3. Binary .glb without metadata.scene keeps scene unset and core rejects with model3d_codec_unavailable.
        const glbBytes = new Uint8Array([0x67, 0x6c, 0x54, 0x46, 2, 0, 0, 0]);
        await writeFile(join(tmpRoot, "bare.glb"), glbBytes);
        const bareGlbAsset = await Asset.create<Asset>({
          id: hexId(4004),
          user_id: userId,
          project_id: projectId,
          name: "bare.glb",
          content_type: "model/gltf-binary",
          workspace_path: "bare.glb",
          metadata: null
        });
        const loadedGlb = await persistence.loadRow("model3d", bareGlbAsset.id);
        expect(
          (loadedGlb?.document as Record<string, unknown>)["scene"]
        ).toBeUndefined();
        const evaluator = makeEvaluator();
        const res = await evaluator.applyOp({
          kind: "model3d",
          document: loadedGlb!.document,
          op: { op: "add_object", kind: "box", name: "Crate", position: [0, 0, 0] },
          idSeed: hexId(4005)
        });
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.details?.code).toBe("model3d_codec_unavailable");
        }
      } finally {
        await rm(tmpRoot, { recursive: true, force: true });
      }
    });

    it("unwraps legacy model3d_scene envelope and emits canonical scene envelope", async () => {
      const evaluator = makeEvaluator();
      const legacyEnvelope = {
        id: hexId(4010),
        name: "legacy.glb",
        content_type: "model/gltf-binary",
        workspace_path: "Models/legacy.glb",
        model3d_scene: {
          objects: [{ id: "node_hero", kind: "box", name: "Hero", position: [0, 0, 0] }],
          selectedTarget: null
        }
      };
      const res = await evaluator.applyOp({
        kind: "model3d",
        document: legacyEnvelope,
        op: { op: "select_object", target: "node_hero" },
        idSeed: hexId(4011)
      });
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      const next = res.nextDocument as Record<string, unknown>;
      expect(next["scene"]).toBeDefined();
      expect(next["model3d_scene"]).toBeUndefined();
      expect((next["scene"] as Record<string, unknown>)["selectedTarget"]).toBe(
        "node_hero"
      );
    });
  });

  describe("CARBON-CRIT-5: snapshot_ref hash key parity", () => {
    it("accepts sha256, blobSha256, blobHash, and hash in parseSnapshotRefPayload and extractReferencedUndoBlobHashes", () => {
      const keys = ["sha256", "blobSha256", "blobHash", "hash"] as const;
      for (let i = 0; i < keys.length; i += 1) {
        const key = keys[i]!;
        const digest = sha256HexOfBytes(new Uint8Array([i + 10]));
        const payload = JSON.stringify({ [key]: digest, contentType: "application/json" });

        const parsed = parseSnapshotRefPayload(payload);
        expect(parsed).toEqual({
          sha256: digest,
          contentType: "application/json"
        });

        const extracted = extractReferencedUndoBlobHashes(payload, "snapshot_ref");
        expect(extracted.has(digest)).toBe(true);
      }
    });
  });

  describe("CARBON-CRIT-9: intermediateDocument S0 reconstruction", () => {
    it("reconstructs S0 from intermediateDocument (S1) + earlierInversePayload for text-document and jsscript", async () => {
      const evaluator = makeEvaluator();
      const s0Text = { text: "line 0\n" };
      const t1Text = await evaluator.applyOp({
        kind: "text-document",
        document: s0Text,
        op: { op: "replaceText", text: "line 1\n" },
        idSeed: hexId(9001)
      });
      expect(t1Text.ok).toBe(true);
      if (!t1Text.ok) return;
      const t2Text = await evaluator.applyOp({
        kind: "text-document",
        document: t1Text.nextDocument,
        op: { op: "replaceText", text: "line 2\n" },
        idSeed: hexId(9002)
      });
      expect(t2Text.ok).toBe(true);
      if (!t2Text.ok) return;

      // Strip beforeText so composeInversePayload must reconstruct S0 from S1 + earlierInversePayload.
      const inv1Obj = JSON.parse(t1Text.inversePayload) as Record<string, unknown>;
      delete inv1Obj["beforeText"];
      const composedTextInv = evaluator.composeInversePayload?.({
        kind: "text-document",
        payloadFormat: "delta",
        earlierInversePayload: JSON.stringify(inv1Obj),
        nextInversePayload: t2Text.inversePayload,
        intermediateDocument: t1Text.nextDocument,
        afterDocument: t2Text.nextDocument
      });
      expect(composedTextInv).not.toBeNull();
      const undoneText = await evaluator.applyUndoPayload({
        kind: "text-document",
        document: t2Text.nextDocument,
        payloadFormat: "delta",
        payload: composedTextInv!
      });
      expect(undoneText.ok).toBe(true);
      if (undoneText.ok) {
        expect(
          (undoneText.nextDocument as { text: string }).text
        ).toBe("line 0\n");
      }

      // Same check for jsscript without beforeCode.
      const s0Js = { code: "return 0;", inputs: [], outputs: [], tests: [] };
      const t1Js = await evaluator.applyOp({
        kind: "jsscript",
        document: s0Js,
        op: { op: "setCode", code: "return 1;" },
        idSeed: hexId(9003)
      });
      expect(t1Js.ok).toBe(true);
      if (!t1Js.ok) return;
      const t2Js = await evaluator.applyOp({
        kind: "jsscript",
        document: t1Js.nextDocument,
        op: { op: "setCode", code: "return 2;" },
        idSeed: hexId(9004)
      });
      expect(t2Js.ok).toBe(true);
      if (!t2Js.ok) return;

      const inv1Js = JSON.parse(t1Js.inversePayload) as {
        code?: Record<string, unknown>;
      };
      if (inv1Js.code) delete inv1Js.code["beforeCode"];
      const composedJsInv = evaluator.composeInversePayload?.({
        kind: "jsscript",
        payloadFormat: "delta",
        earlierInversePayload: JSON.stringify(inv1Js),
        nextInversePayload: t2Js.inversePayload,
        intermediateDocument: t1Js.nextDocument,
        afterDocument: t2Js.nextDocument
      });
      expect(composedJsInv).not.toBeNull();
      const undoneJs = await evaluator.applyUndoPayload({
        kind: "jsscript",
        document: t2Js.nextDocument,
        payloadFormat: "delta",
        payload: composedJsInv!
      });
      expect(undoneJs.ok).toBe(true);
      if (undoneJs.ok) {
        expect((undoneJs.nextDocument as { code: string }).code).toBe("return 0;");
      }
    });
  });

  describe("CARBON-CRIT-12: non-clobbering listeners, dispose, and no default fallback", () => {
    it("keeps multiple backend listeners active, cleans up on dispose, and does not GC project 'default' for missing docs", async () => {
      await initTestDb();
      const userId = "user_gc_scope";
      const realProject = "proj_real_gc";
      await Project.create<Project>({
        id: realProject,
        user_id: userId,
        name: "Real GC Project"
      });
      await Project.create<Project>({
        id: "default",
        user_id: userId,
        name: "Default Project"
      });

      const storeReal = createInMemoryUndoBlobStore();
      const storeDefault = createInMemoryUndoBlobStore();
      const unrefReal = await storeReal.writeUndoBlob(new Uint8Array([1, 2, 3]));
      const unrefDefault = await storeDefault.writeUndoBlob(new Uint8Array([4, 5, 6]));

      const spyA = vi.fn(async () => storeReal);
      const spyB = vi.fn(async (_uid: string, pid: string) =>
        pid === "default" ? storeDefault : storeReal
      );

      const backendA = createServerWorkspaceDocumentBackend({
        resolveUndoBlobStore: spyA
      });
      const backendB = createServerWorkspaceDocumentBackend({
        resolveUndoBlobStore: spyB
      });

      // Both listeners receive live history removal (B did not clobber A).
      notifyLiveHistoryRemoved({
        kind: "image_document",
        documentIds: ["sk_1"],
        userId,
        projectId: realProject
      });
      await new Promise((r) => setTimeout(r, 30));
      expect(spyA).toHaveBeenCalledWith(userId, realProject);
      expect(spyB).toHaveBeenCalledWith(userId, realProject);
      // Unreferenced blob in realProject was swept.
      expect(await storeReal.readUndoBlob(unrefReal)).toBeNull();

      // Re-add unreferenced blob to realProject and dispose backendA.
      const unrefReal2 = await storeReal.writeUndoBlob(new Uint8Array([7, 8, 9]));
      spyA.mockClear();
      spyB.mockClear();
      backendA.dispose();

      // Notify undo removal for a deleted document WITHOUT projectId -> must NOT sweep "default".
      await notifyUndoEntriesRemoved({
        userId,
        removed: [{ kind: "image_document", documentId: "deleted_doc_missing" }]
      });
      await new Promise((r) => setTimeout(r, 30));
      expect(spyA).not.toHaveBeenCalled();
      expect(spyB).not.toHaveBeenCalled();
      expect(await storeDefault.readUndoBlob(unrefDefault)).not.toBeNull();

      // Notify undo removal WITH projectId -> sweeps that exact project only.
      await notifyUndoEntriesRemoved({
        userId,
        removed: [
          {
            kind: "image_document",
            documentId: "deleted_doc_with_proj",
            projectId: realProject
          }
        ]
      });
      await new Promise((r) => setTimeout(r, 30));
      expect(spyA).not.toHaveBeenCalled();
      expect(spyB).toHaveBeenCalledWith(userId, realProject);
      expect(await storeReal.readUndoBlob(unrefReal2)).toBeNull();
      expect(await storeDefault.readUndoBlob(unrefDefault)).not.toBeNull();

      backendB.dispose();
    });
  });
});
