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
import type {
  CommitDocumentPatchRequest,
  DocumentBackend,
  DocumentMutationOutcome
} from "@nodetool-ai/document-services/backend";
import {
  applyOperation,
  createModel3DFile,
  listScene,
  parseModel3D,
  parseOperation,
  serializeModel3D
} from "@nodetool-ai/model3d";
import { parseGameDraftVersionInfo } from "@nodetool-ai/models";
import { deriveDeterministicDocumentId } from "@nodetool-ai/protocol";
import {
  applyLiveDocumentBatch,
  applyLiveDocumentOp,
  extractModel3dSceneFromBytes,
  getLiveDocumentSnapshot,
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
});
