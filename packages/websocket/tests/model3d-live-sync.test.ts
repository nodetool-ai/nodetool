import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearAssetBackendResolver,
  setAssetBackendResolver,
  type AssetBackend
} from "@nodetool-ai/asset-services/backend";
import {
  DocumentConflictError,
  DocumentValidationError,
  type CommitDocumentPatchRequest,
  type DocumentBackend,
  type DocumentDeltasSinceResult,
  type DocumentMutationOutcome,
  type DocumentRevisionDeltaEntry,
  type DocumentSnapshotResult
} from "@nodetool-ai/document-services/backend";
import {
  applyOperation,
  createModel3DFile,
  listScene,
  parseModel3D,
  parseOperation,
  selectedId,
  serializeModel3D
} from "@nodetool-ai/model3d";
import { parseGameDraftVersionInfo } from "@nodetool-ai/models";
import { deriveDeterministicDocumentId } from "@nodetool-ai/protocol";
import {
  applyLiveDocumentBatch,
  applyLiveDocumentOp,
  extractModel3dSceneFromBytes,
  getLiveDocumentSnapshot,
  hydrateModel3dSnapshot,
  isModel3dAssetPayload,
  mergeModel3dSceneMetadata
} from "../src/lib/model3d-live-sync.js";

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function makeSeedGlb(objectName = "SeedAnchor"): Uint8Array {
  const file = createModel3DFile("TestScene");
  file.format = "glb";
  applyOperation(
    file,
    parseOperation({
      op: "add_object",
      kind: "box",
      name: objectName,
      position: [0, 0.5, 0]
    })
  );
  return serializeModel3D(file);
}

const tempDirs: string[] = [];

afterEach(async () => {
  clearAssetBackendResolver();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("model3d-live-sync (F3)", () => {
  it("extracts canonical metadata.scene from .glb bytes and ignores non-glTF payloads", () => {
    const glb = makeSeedGlb("SeedAnchor");
    expect(isModel3dAssetPayload("model/gltf-binary", glb)).toBe(true);
    expect(isModel3dAssetPayload(undefined, glb)).toBe(true);

    const scene = extractModel3dSceneFromBytes(glb);
    expect(scene).not.toBeNull();
    expect(scene?.version).toBe(1);
    expect(scene?.objects).toHaveLength(1);
    expect(scene?.objects[0]?.name).toBe("SeedAnchor");
    expect(scene?.objects[0]?.id).toBe(scene?.objects[0]?.uuid);

    const merged = mergeModel3dSceneMetadata(
      { keep: true, model3d_scene: { version: 1, objects: [] } },
      glb
    );
    expect(merged).toBeDefined();
    expect(merged?.["keep"]).toBe(true);
    expect(merged?.["model3d_scene"]).toBeUndefined();
    const mergedScene = merged?.["scene"] as
      | { objects: Array<{ name: string }> }
      | undefined;
    expect(mergedScene?.objects[0]?.name).toBe("SeedAnchor");

    const fakeBinary = new TextEncoder().encode("glTF_BINARY_V0");
    expect(extractModel3dSceneFromBytes(fakeBinary)).toBeNull();
    expect(mergeModel3dSceneMetadata({ keep: true }, fakeBinary)).toBeUndefined();

    const syntheticJson = new TextEncoder().encode(
      JSON.stringify({ version: 1, objects: [{ id: "o1", name: "Synth" }] })
    );
    expect(extractModel3dSceneFromBytes(syntheticJson)).toBeNull();
  });

  it("applies live ops onto real .glb files via commitPatch(snapshot_ref), keeps metadata.scene synced, and hydrates snapshots from disk", async () => {
    const dir = await mkdtemp(join(tmpdir(), "nodetool-m3d-sync-"));
    tempDirs.push(dir);
    const glbPath = join(dir, "scene.glb");
    const seedGlb = makeSeedGlb("SeedAnchor");
    await writeFile(glbPath, seedGlb);

    setAssetBackendResolver(
      () =>
        ({
          localPath: async () => glbPath
        }) as unknown as AssetBackend
    );

    const committedPatches: CommitDocumentPatchRequest[] = [];
    const applyOpSpy = vi.fn();

    const backend = {
      getSnapshot: vi.fn(async () => ({
        kind: "model3d",
        id: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        revision: committedPatches.length,
        updatedAt: "2026-12-27T16:30:00.000Z",
        schemaVersion: 1,
        document: {
          id: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          name: "scene.glb",
          content_type: "model/gltf-binary",
          scene: { version: 1, objects: [], selectedTarget: null }
        },
        history: {
          canUndo: false,
          canRedo: false,
          undoCount: 0,
          redoCount: 0,
          entries: []
        }
      })) as unknown as DocumentBackend["getSnapshot"],
      applyOp: applyOpSpy,
      applyBatch: vi.fn(),
      commitPatch: vi.fn(async (req: CommitDocumentPatchRequest): Promise<DocumentMutationOutcome> => {
        committedPatches.push(req);
        if (req.fileBytes) {
          await writeFile(glbPath, req.fileBytes);
        }
        return {
          kind: "model3d",
          id: req.id,
          revision: req.expectedRevision + 1,
          updatedAt: "2026-12-27T16:31:00.000Z",
          mutationId: req.mutationId,
          replayed: false,
          delta: req.delta,
          history: {
            canUndo: true,
            canRedo: false,
            undoCount: 1,
            redoCount: 0,
            entries: []
          }
        };
      })
    } as unknown as DocumentBackend;

    // 1. Before any op, getLiveDocumentSnapshot hydrates SeedAnchor from .glb even if DB scene was empty.
    const snap0 = await getLiveDocumentSnapshot<{
      scene?: { objects: Array<{ name: string }> };
    }>(backend, {
      userId: "1",
      kind: "model3d",
      id: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    });
    expect(snap0.document.scene?.objects.map((o) => o.name)).toEqual(["SeedAnchor"]);

    // 2. applyLiveDocumentOp writes real .glb bytes with McpBox + synced metadata.scene + deterministic idMap.
    const mutId = "11111111111111111111111111111111";
    const outcome = await applyLiveDocumentOp(backend, {
      userId: "1",
      kind: "model3d",
      id: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      op: {
        op: "add_object",
        kind: "box",
        name: "McpBox",
        position: [1, 2, 3],
        scale: [2, 2, 2],
        color: "#ff0000"
      },
      expectedRevision: 0,
      mutationId: mutId,
      idSeed: mutId,
      editingInstance: "mcp"
    });

    expect(applyOpSpy).not.toHaveBeenCalled();
    expect(committedPatches).toHaveLength(1);
    const patch = committedPatches[0]!;
    expect(patch.payloadFormat).toBe("snapshot_ref");
    expect(patch.inversePayload).toBe(sha256Hex(seedGlb));
    expect(patch.fileBytes).toBeDefined();
    expect(patch.forwardPayload).toBe(sha256Hex(patch.fileBytes!));

    const expectedObjId = deriveDeterministicDocumentId(mutId, 0, 0);
    expect(outcome.idMap).toEqual({ object: expectedObjId });

    // Disk .glb is valid glTF 2.0 binary containing both SeedAnchor and McpBox with the deterministic id.
    const diskBytes = new Uint8Array(await readFile(glbPath));
    const parsedDisk = parseModel3D(diskBytes);
    const diskObjects = listScene(parsedDisk.json);
    expect(diskObjects.map((o) => o.name)).toEqual(["SeedAnchor", "McpBox"]);
    const mcpObj = diskObjects.find((o) => o.name === "McpBox");
    expect(mcpObj?.uuid).toBe(expectedObjId);
    expect(mcpObj?.scale).toEqual([2, 2, 2]);
    expect(mcpObj?.materialColor).toBe("#ff0000");

    // nextDocumentJson carries the synced { scene } envelope.
    const nextDoc = JSON.parse(patch.nextDocumentJson!) as {
      scene: { objects: Array<{ name: string; uuid: string }> };
    };
    expect(nextDoc.scene.objects.map((o) => o.name)).toEqual(["SeedAnchor", "McpBox"]);

    // 3. Batch ops also work atomically and update the .glb on disk.
    const batchMutId = "22222222222222222222222222222222";
    await applyLiveDocumentBatch(backend, {
      userId: "1",
      kind: "model3d",
      id: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      ops: [
        { op: "rename_object", target: "McpBox", name: "RenamedBox" },
        { op: "set_visibility", target: "RenamedBox", visible: false }
      ],
      expectedRevision: 1,
      mutationId: batchMutId
    });
    const afterBatch = listScene(parseModel3D(new Uint8Array(await readFile(glbPath))).json);
    const renamed = afterBatch.find((o) => o.name === "RenamedBox");
    expect(renamed).toBeDefined();
    expect(renamed?.visible).toBe(false);

    // 4. External .glb write (e.g., Web Model3DSurface or CLI) is immediately visible via getLiveDocumentSnapshot.
    const externalGlb = makeSeedGlb("WebSavedSphere");
    await writeFile(glbPath, externalGlb);
    const snapAfterExternal = await getLiveDocumentSnapshot<{
      scene?: { objects: Array<{ name: string }> };
    }>(backend, {
      userId: "1",
      kind: "model3d",
      id: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    });
    expect(snapAfterExternal.document.scene?.objects.map((o) => o.name)).toEqual([
      "WebSavedSphere"
    ]);
  });

  it("falls back to backend.applyOp for non-glTF binary model3d fixtures", async () => {
    const dir = await mkdtemp(join(tmpdir(), "nodetool-m3d-fallback-"));
    tempDirs.push(dir);
    const glbPath = join(dir, "fake.glb");
    await writeFile(glbPath, "GLB_DUMMY_BYTES");

    setAssetBackendResolver(
      () =>
        ({
          localPath: async () => glbPath
        }) as unknown as AssetBackend
    );

    const fallbackOutcome: DocumentMutationOutcome = {
      kind: "model3d",
      id: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      revision: 1,
      updatedAt: "2026-12-27T16:31:00.000Z",
      mutationId: "33333333333333333333333333333333",
      replayed: false,
      history: {
        canUndo: true,
        canRedo: false,
        undoCount: 1,
        redoCount: 0,
        entries: []
      }
    };
    const applyOpSpy = vi.fn(async () => fallbackOutcome);
    const commitPatchSpy = vi.fn();

    const backend = {
      applyOp: applyOpSpy,
      commitPatch: commitPatchSpy
    } as unknown as DocumentBackend;

    const result = await applyLiveDocumentOp(backend, {
      userId: "1",
      kind: "model3d",
      id: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      op: { op: "add_object", kind: "box", name: "Crate" },
      expectedRevision: 0,
      mutationId: "33333333333333333333333333333333"
    });

    expect(result).toBe(fallbackOutcome);
    expect(applyOpSpy).toHaveBeenCalledTimes(1);
    expect(commitPatchSpy).not.toHaveBeenCalled();
  });

  it("parses the daemon's 64-char sha256 game draft_version_id format cleanly (F2)", () => {
    const body = JSON.stringify({ scenes: [{ id: "room", entities: [] }] });
    const digest = createHash("sha256").update(body).digest("hex");
    const updatedAt = "2026-12-27T16:30:00.000Z";
    const encoded = Buffer.from(updatedAt, "utf8").toString("base64url");
    const rand = "0123456789abcdef0123456789abcdef";
    const versionId = `${digest}.${encoded}.${rand}`;
    expect(parseGameDraftVersionInfo(versionId)).toEqual({
      digest,
      baseUpdatedAt: updatedAt
    });
  });

  it("ASTRA-PY-10: routes replace_scene and mixed batches through GLB serialization and rejects unsupported kinds", async () => {
    const dir = await mkdtemp(join(tmpdir(), "nodetool-m3d-py10-"));
    tempDirs.push(dir);
    const glbPath = join(dir, "scene.glb");
    const seedGlb = makeSeedGlb("OldSeed");
    await writeFile(glbPath, seedGlb);
    let currentHash = sha256Hex(seedGlb);

    setAssetBackendResolver(
      () =>
        ({
          localPath: async () => glbPath
        }) as unknown as AssetBackend
    );

    let rev = 0;
    const applyOpSpy = vi.fn();
    const applyBatchSpy = vi.fn();
    const commitPatchSpy = vi.fn(
      async (req: CommitDocumentPatchRequest): Promise<DocumentMutationOutcome> => {
        if (req.fileBytes) {
          await writeFile(glbPath, req.fileBytes);
          currentHash = sha256Hex(req.fileBytes);
        }
        rev = req.expectedRevision + 1;
        return {
          kind: "model3d",
          id: req.id,
          baseRevision: req.expectedRevision,
          revision: rev,
          updatedAt: "2026-12-27T17:00:00.000Z",
          mutationId: req.mutationId,
          replayed: false,
          delta: req.delta,
          history: {
            canUndo: true,
            canRedo: false,
            undoLabel: "",
            redoLabel: "",
            undoDepth: rev,
            redoDepth: 0
          }
        };
      }
    );

    const backend = {
      getSnapshot: vi.fn(async () => ({
        kind: "model3d",
        id: "cccccccccccccccccccccccccccccccc",
        projectId: "personal:1",
        revision: rev,
        updatedAt: "2026-12-27T17:00:00.000Z",
        schemaVersion: 1,
        document: {
          id: "cccccccccccccccccccccccccccccccc",
          name: "scene.glb",
          content_type: "model/gltf-binary",
          content_hash: currentHash,
          scene: { version: 1, objects: [], selectedTarget: null }
        },
        history: {
          canUndo: false,
          canRedo: false,
          undoLabel: "",
          redoLabel: "",
          undoDepth: 0,
          redoDepth: 0
        }
      })) as unknown as DocumentBackend["getSnapshot"],
      applyOp: applyOpSpy,
      applyBatch: applyBatchSpy,
      commitPatch: commitPatchSpy
    } as unknown as DocumentBackend;

    // 1. Mixed batch with replace_scene + set_transform writes real GLB bytes and survives reload.
    await applyLiveDocumentBatch(backend, {
      userId: "1",
      kind: "model3d",
      id: "cccccccccccccccccccccccccccccccc",
      ops: [
        {
          op: "replace_scene",
          scene: {
            objects: [
              {
                id: "fresh-box-1",
                kind: "box",
                name: "ReplacedBox",
                position: [0, 0, 0],
                color: "#00ff00"
              }
            ],
            selectedTarget: "fresh-box-1"
          }
        },
        {
          op: "set_transform",
          target: "fresh-box-1",
          position: [4, 5, 6]
        }
      ],
      expectedRevision: 0,
      mutationId: "44444444444444444444444444444444"
    });

    expect(applyOpSpy).not.toHaveBeenCalled();
    expect(applyBatchSpy).not.toHaveBeenCalled();
    expect(commitPatchSpy).toHaveBeenCalledTimes(1);

    const snapAfterReplace = await getLiveDocumentSnapshot<{
      scene?: {
        objects: Array<{ id: string; name: string; position: number[] }>;
        selectedTarget: string | null;
      };
    }>(backend, {
      userId: "1",
      kind: "model3d",
      id: "cccccccccccccccccccccccccccccccc"
    });
    expect(snapAfterReplace.document.scene?.objects).toHaveLength(1);
    expect(snapAfterReplace.document.scene?.objects[0]).toMatchObject({
      id: "fresh-box-1",
      name: "ReplacedBox",
      position: [4, 5, 6]
    });
    expect(snapAfterReplace.document.scene?.selectedTarget).toBe("fresh-box-1");

    // 2. Unsupported object kind in replace_scene rejects BEFORE committing (no metadata-only fallback).
    await expect(
      applyLiveDocumentOp(backend, {
        userId: "1",
        kind: "model3d",
        id: "cccccccccccccccccccccccccccccccc",
        op: {
          op: "replace_scene",
          scene: {
            objects: [{ id: "m1", kind: "mesh", name: "ArbitraryMesh" }],
            selectedTarget: null
          }
        },
        expectedRevision: 1,
        mutationId: "55555555555555555555555555555555"
      })
    ).rejects.toMatchObject({
      code: "validation",
      failedIndex: 0
    });
    expect(applyOpSpy).not.toHaveBeenCalled();
    expect(commitPatchSpy).toHaveBeenCalledTimes(1);

    // 3. Clearing the scene via replace_scene with empty objects persists empty GLB across reload.
    await applyLiveDocumentOp(backend, {
      userId: "1",
      kind: "model3d",
      id: "cccccccccccccccccccccccccccccccc",
      op: {
        op: "replace_scene",
        scene: { objects: [], selectedTarget: null }
      },
      expectedRevision: 1,
      mutationId: "66666666666666666666666666666666"
    });
    const snapAfterClear = await getLiveDocumentSnapshot<{
      scene?: { objects: unknown[]; selectedTarget: string | null };
    }>(backend, {
      userId: "1",
      kind: "model3d",
      id: "cccccccccccccccccccccccccccccccc"
    });
    expect(snapAfterClear.document.scene?.objects).toEqual([]);
    expect(snapAfterClear.document.scene?.selectedTarget).toBeNull();
  });

  it("ASTRA-PY-11 & ASTRA-PY-26: rejects duplicate object IDs with failedIndex and keeps selectedTarget synced to replaced ID", async () => {
    const dir = await mkdtemp(join(tmpdir(), "nodetool-m3d-py11-26-"));
    tempDirs.push(dir);
    const glbPath = join(dir, "scene.glb");
    const seedGlb = makeSeedGlb("SeedAnchor");
    await writeFile(glbPath, seedGlb);

    setAssetBackendResolver(
      () =>
        ({
          localPath: async () => glbPath
        }) as unknown as AssetBackend
    );

    const committedPatches: CommitDocumentPatchRequest[] = [];
    const backend = {
      applyOp: vi.fn(),
      applyBatch: vi.fn(),
      commitPatch: vi.fn(
        async (req: CommitDocumentPatchRequest): Promise<DocumentMutationOutcome> => {
          committedPatches.push(req);
          if (req.fileBytes) {
            await writeFile(glbPath, req.fileBytes);
          }
          return {
            kind: "model3d",
            id: req.id,
            baseRevision: req.expectedRevision,
            revision: req.expectedRevision + 1,
            updatedAt: "2026-12-27T17:05:00.000Z",
            mutationId: req.mutationId,
            replayed: false,
            delta: req.delta,
            history: {
              canUndo: true,
              canRedo: false,
              undoLabel: "",
              redoLabel: "",
              undoDepth: 1,
              redoDepth: 0
            }
          };
        }
      )
    } as unknown as DocumentBackend;

    // ASTRA-PY-26: add_object replaces node ID AND updates nodetool_selected / selectedTarget to match.
    const addMut = "77777777777777777777777777777777";
    const addOutcome = await applyLiveDocumentOp(backend, {
      userId: "1",
      kind: "model3d",
      id: "dddddddddddddddddddddddddddddddd",
      op: {
        op: "add_object",
        id: "hero-box",
        kind: "box",
        name: "HeroBox",
        position: [1, 1, 1]
      },
      expectedRevision: 0,
      mutationId: addMut
    });

    expect(addOutcome.idMap).toEqual({ object: "hero-box" });
    const parsedDisk = parseModel3D(new Uint8Array(await readFile(glbPath)));
    expect(selectedId(parsedDisk.json)).toBe("hero-box");
    const patchDoc = JSON.parse(committedPatches[0]!.nextDocumentJson!) as {
      scene: { selectedTarget: string | null };
    };
    expect(patchDoc.scene.selectedTarget).toBe("hero-box");
    expect(
      (committedPatches[0]!.delta as { selectedTarget?: string | null })
        .selectedTarget
    ).toBe("hero-box");

    // ASTRA-PY-11: Duplicate ID in a batch rejects with validation/duplicate_id & failedIndex=0
    // and NEVER redirects the subsequent set_transform to the existing hero-box.
    await expect(
      applyLiveDocumentBatch(backend, {
        userId: "1",
        kind: "model3d",
        id: "dddddddddddddddddddddddddddddddd",
        ops: [
          {
            op: "add_object",
            id: "hero-box",
            kind: "sphere",
            name: "CollisionSphere",
            position: [9, 9, 9]
          },
          {
            op: "set_transform",
            target: "hero-box",
            position: [99, 99, 99]
          }
        ],
        expectedRevision: 1,
        mutationId: "88888888888888888888888888888888"
      })
    ).rejects.toSatisfy((err: unknown) => {
      return (
        err instanceof DocumentValidationError &&
        err.failedIndex === 0 &&
        err.details?.code === "duplicate_id"
      );
    });

    // Existing hero-box on disk must remain untouched at [1, 1, 1].
    const afterReject = listScene(
      parseModel3D(new Uint8Array(await readFile(glbPath))).json
    );
    const hero = afterReject.find((o) => o.uuid === "hero-box");
    expect(hero?.position).toEqual([1, 1, 1]);
    expect(committedPatches).toHaveLength(1);
  });

  it("ASTRA-PY-25: replays committed non-repeatable ops with idMap across same-process and restarted backends and rejects mutationId reuse", async () => {
    const dir = await mkdtemp(join(tmpdir(), "nodetool-m3d-py25-"));
    tempDirs.push(dir);
    const glbPath = join(dir, "scene.glb");
    await writeFile(glbPath, makeSeedGlb("ObjectA"));

    setAssetBackendResolver(
      () =>
        ({
          localPath: async () => glbPath
        }) as unknown as AssetBackend
    );

    const deltaLog: DocumentRevisionDeltaEntry[] = [];
    let currentRev = 0;

    const makeBackend = () => {
      const commitPatch = vi.fn(
        async (req: CommitDocumentPatchRequest): Promise<DocumentMutationOutcome> => {
          if (req.fileBytes) {
            await writeFile(glbPath, req.fileBytes);
          }
          currentRev = req.expectedRevision + 1;
          deltaLog.push({
            baseRevision: req.expectedRevision,
            revision: currentRev,
            transitionType: "apply",
            mutationId: req.mutationId,
            actorInstance: req.editingInstance ?? "mcp",
            delta: req.delta
          });
          return {
            kind: "model3d",
            id: req.id,
            baseRevision: req.expectedRevision,
            revision: currentRev,
            updatedAt: "2026-12-27T17:10:00.000Z",
            mutationId: req.mutationId,
            replayed: false,
            delta: req.delta,
            history: {
              canUndo: true,
              canRedo: false,
              undoLabel: "",
              redoLabel: "",
              undoDepth: currentRev,
              redoDepth: 0
            }
          };
        }
      );
      const getDeltasSince = vi.fn(
        async (req: { fromRevision: number; id: string }): Promise<DocumentDeltasSinceResult> => ({
          kind: "model3d",
          id: req.id,
          currentRevision: currentRev,
          updatedAt: "2026-12-27T17:10:00.000Z",
          fullReloadRequired: false,
          deltas: deltaLog.filter((d) => d.revision > req.fromRevision),
          history: {
            canUndo: true,
            canRedo: false,
            undoLabel: "",
            redoLabel: "",
            undoDepth: currentRev,
            redoDepth: 0
          }
        })
      );
      return {
        commitPatch,
        getDeltasSince,
        applyOp: vi.fn(),
        applyBatch: vi.fn()
      } as unknown as DocumentBackend & {
        commitPatch: ReturnType<typeof vi.fn>;
        getDeltasSince: ReturnType<typeof vi.fn>;
      };
    };

    const backend1 = makeBackend();
    const docId = "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";

    // 1. Commit rename_object ObjectA -> ObjectB.
    const renameMut = "99999999999999999999999999999999";
    const firstRename = await applyLiveDocumentOp(backend1, {
      userId: "1",
      kind: "model3d",
      id: docId,
      op: { op: "rename_object", target: "ObjectA", name: "ObjectB" },
      expectedRevision: 0,
      mutationId: renameMut
    });
    expect(firstRename.revision).toBe(1);
    expect(firstRename.replayed).toBe(false);

    // 2. Same-process retry of identical rename (ObjectA no longer exists on disk) replays cleanly.
    const sameProcessReplay = await applyLiveDocumentOp(backend1, {
      userId: "1",
      kind: "model3d",
      id: docId,
      op: { op: "rename_object", target: "ObjectA", name: "ObjectB" },
      expectedRevision: 0,
      mutationId: renameMut
    });
    expect(sameProcessReplay.replayed).toBe(true);
    expect(sameProcessReplay.revision).toBe(1);
    expect(backend1.commitPatch).toHaveBeenCalledTimes(1);

    // 3. Commit add_object to verify idMap persistence across a fresh backend instance (simulated restart).
    const addMut = "aaaaaaaaaaaaaaaaaaaaaaaaaaaa1111";
    const firstAdd = await applyLiveDocumentOp(backend1, {
      userId: "1",
      kind: "model3d",
      id: docId,
      op: { op: "add_object", kind: "box", name: "IdemBox" },
      expectedRevision: 1,
      mutationId: addMut,
      idSeed: addMut
    });
    const expectedAddId = deriveDeterministicDocumentId(addMut, 0, 0);
    expect(firstAdd.idMap).toEqual({ object: expectedAddId });

    const restartedBackend = makeBackend();
    const restartedRenameReplay = await applyLiveDocumentOp(restartedBackend, {
      userId: "1",
      kind: "model3d",
      id: docId,
      op: { op: "rename_object", target: "ObjectA", name: "ObjectB" },
      expectedRevision: 0,
      mutationId: renameMut
    });
    expect(restartedRenameReplay.replayed).toBe(true);
    expect(restartedRenameReplay.revision).toBe(1);
    expect(restartedBackend.commitPatch).not.toHaveBeenCalled();

    const restartedAddReplay = await applyLiveDocumentOp(restartedBackend, {
      userId: "1",
      kind: "model3d",
      id: docId,
      op: { op: "add_object", kind: "box", name: "IdemBox" },
      expectedRevision: 1,
      mutationId: addMut,
      idSeed: addMut
    });
    expect(restartedAddReplay.replayed).toBe(true);
    expect(restartedAddReplay.revision).toBe(2);
    expect(restartedAddReplay.idMap).toEqual({ object: expectedAddId });

    // 4. Reusing mutationId with different arguments throws mutation_id_reused Conflict.
    await expect(
      applyLiveDocumentOp(restartedBackend, {
        userId: "1",
        kind: "model3d",
        id: docId,
        op: { op: "rename_object", target: "ObjectB", name: "ObjectC" },
        expectedRevision: 0,
        mutationId: renameMut
      })
    ).rejects.toSatisfy((err: unknown) => {
      return (
        err instanceof DocumentConflictError &&
        err.conflictCode === "mutation_id_reused"
      );
    });
  });

  it("ASTRA-PY-27: verifies content_hash during snapshot hydration and retries on concurrent revision advance", async () => {
    const dir = await mkdtemp(join(tmpdir(), "nodetool-m3d-py27-"));
    tempDirs.push(dir);
    const glbPath = join(dir, "scene.glb");
    const rev20Glb = makeSeedGlb("Rev20Box");
    const rev21Glb = makeSeedGlb("Rev21Sphere");
    const hash20 = sha256Hex(rev20Glb);
    const hash21 = sha256Hex(rev21Glb);
    await writeFile(glbPath, rev20Glb);

    setAssetBackendResolver(
      () =>
        ({
          localPath: async () => glbPath
        }) as unknown as AssetBackend
    );

    // 1. Simulate a concurrent commit updating disk from rev 20 -> rev 21 between
    //    backend.getSnapshot() (rev 20, hash20) and readModel3dAssetBytes() (rev21Glb).
    let snapCall = 0;
    const getSnapshot = vi.fn(async (): Promise<DocumentSnapshotResult<Record<string, unknown>>> => {
      snapCall += 1;
      if (snapCall === 1) {
        // Concurrent commit lands on disk right after metadata read of rev 20.
        await writeFile(glbPath, rev21Glb);
        return {
          kind: "model3d",
          id: "ffffffffffffffffffffffffffffffff",
          projectId: "personal:1",
          revision: 20,
          updatedAt: "2026-12-27T17:20:00.000Z",
          schemaVersion: 1,
          document: {
            id: "ffffffffffffffffffffffffffffffff",
            name: "scene.glb",
            content_type: "model/gltf-binary",
            content_hash: hash20,
            scene: { version: 1, objects: [{ id: "old", name: "Rev20Box" }], selectedTarget: null }
          },
          history: {
            canUndo: false,
            canRedo: false,
            undoLabel: "",
            redoLabel: "",
            undoDepth: 0,
            redoDepth: 0
          }
        };
      }
      return {
        kind: "model3d",
        id: "ffffffffffffffffffffffffffffffff",
        projectId: "personal:1",
        revision: 21,
        updatedAt: "2026-12-27T17:20:01.000Z",
        schemaVersion: 1,
        document: {
          id: "ffffffffffffffffffffffffffffffff",
          name: "scene.glb",
          content_type: "model/gltf-binary",
          content_hash: hash21,
          scene: { version: 1, objects: [], selectedTarget: null }
        },
        history: {
          canUndo: true,
          canRedo: false,
          undoLabel: "",
          redoLabel: "",
          undoDepth: 1,
          redoDepth: 0
        }
      };
    });

    const backend = { getSnapshot } as unknown as DocumentBackend;
    const consistent = await getLiveDocumentSnapshot<{
      content_hash?: string;
      scene?: { objects: Array<{ name: string }> };
    }>(backend, {
      userId: "1",
      kind: "model3d",
      id: "ffffffffffffffffffffffffffffffff"
    });

    expect(getSnapshot).toHaveBeenCalledTimes(2);
    expect(consistent.revision).toBe(21);
    expect(consistent.document.content_hash).toBe(hash21);
    expect(consistent.document.scene?.objects.map((o) => o.name)).toEqual([
      "Rev21Sphere"
    ]);

    // 2. Direct hydrateModel3dSnapshot refuses to mix rev 20 metadata with rev 21 disk bytes.
    const mismatchedSnap: DocumentSnapshotResult<{
      content_hash: string;
      scene: { version: 1; objects: Array<{ name: string }>; selectedTarget: null };
    }> = {
      kind: "model3d",
      id: "ffffffffffffffffffffffffffffffff",
      projectId: "personal:1",
      revision: 20,
      updatedAt: "2026-12-27T17:20:00.000Z",
      schemaVersion: 1,
      document: {
        content_hash: hash20,
        scene: { version: 1, objects: [{ name: "Rev20Box" }], selectedTarget: null }
      },
      history: {
        canUndo: false,
        canRedo: false,
        undoLabel: "",
        redoLabel: "",
        undoDepth: 0,
        redoDepth: 0
      }
    };
    const hydrated = await hydrateModel3dSnapshot(mismatchedSnap, "1");
    expect(hydrated.document.scene.objects.map((o) => o.name)).toEqual(["Rev20Box"]);
  });
});
