/**
 * `timeline.blockout` — tRPC. Real SQLite database and a temporary
 * `FileStorageAdapter`: the procedures run `create_model3d` and
 * `edit_model3d`, so the bytes written are read back and parsed.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { rmSync } from "node:fs";
import { FileStorageAdapter } from "@nodetool-ai/storage";

// Hoisted with the mock below, so it can name no import.
const { storageDir } = vi.hoisted(() => ({
  storageDir: `${process.env["TMPDIR"] ?? "/tmp"}/nodetool-timeline-blockout-${process.pid}`
}));

// The server's adapter: a file store that also reads assets kept in project folders.
vi.mock("@nodetool-ai/asset-services/storage", async () => {
  const { ProjectAssetStorageAdapter } = await import(
    "@nodetool-ai/asset-services/project-asset-storage"
  );
  const adapter = new ProjectAssetStorageAdapter(new FileStorageAdapter(storageDir));
  return { getAssetAdapter: () => adapter, getTempAdapter: () => adapter };
});

import { Asset, TimelineSequence, initTestDb } from "@nodetool-ai/models";
import {
  applyOperation,
  BLOCKOUT_SET_GROUND_SIZE,
  createModel3DFile,
  listScene,
  parseModel3D,
  serializeModel3D
} from "@nodetool-ai/model3d";
import { createAssetModelInterface, readAssetFileBytes } from "@nodetool-ai/asset-services";
import {
  DEFAULT_MODEL3D_REFERENCE_PASS,
  computeModel3DReferenceHash,
  describeModel3DCameraMove,
  model3dBlockoutTakeKey,
  type TimelineClip
} from "@nodetool-ai/timeline";
import {
  projectWithFolder,
  useProjectFolders,
  type ProjectFolderFixture
} from "./project-folder-fixture.js";
import { appRouter } from "../src/trpc/router.js";
import { createCallerFactory } from "../src/trpc/index.js";
import type { Context } from "../src/trpc/context.js";

const createCaller = createCallerFactory(appRouter);
const USER_ID = "blockout-user";

function makeCtx(overrides: Partial<Context> = {}): Context {
  return {
    userId: USER_ID,
    registry: {} as never,
    apiOptions: { metadataRoots: [], registry: {} as never } as never,
    pythonBridge: {} as never,
    getPythonBridgeReady: () => false,
    ...overrides
  };
}

async function timeline(): Promise<TimelineSequence> {
  const { project } = await projectWithFolder(USER_ID, "Blockout");
  const seq = new TimelineSequence({ user_id: USER_ID, project_id: project.id, name: "x" });
  await seq.save();
  return seq;
}

async function objectsOf(assetId: string) {
  const asset = await Asset.find(USER_ID, assetId);
  if (!asset) throw new Error(`asset ${assetId} missing`);
  return listScene(parseModel3D(await readAssetFileBytes(asset)).json);
}

async function boxModel(userId: string): Promise<string> {
  const file = createModel3DFile("Chair");
  file.format = "glb";
  applyOperation(file, { op: "add_object", kind: "box", name: "Seat" });
  const asset = await createAssetModelInterface({
    userId,
    name: "Chair.glb",
    contentType: "model/gltf-binary",
    content: serializeModel3D(file)
  });
  return asset.id;
}

let folders: ProjectFolderFixture;

beforeEach(async () => {
  initTestDb();
  folders = await useProjectFolders([USER_ID, "someone-else"]);
});

afterEach(async () => {
  await folders.cleanup();
});

afterAll(() => {
  rmSync(storageDir, { recursive: true, force: true });
});

describe("timeline.blockout", () => {
  it("createSet stores a GLB with one ground plane", async () => {
    const seq = await timeline();
    const caller = createCaller(makeCtx());
    const set = await caller.timeline.blockout.createSet({ timelineId: seq.id, name: "Blockout set" });
    expect(set).toMatchObject({ name: "Blockout set.glb", content_type: "model/gltf-binary" });
    const objects = await objectsOf(set.id);
    expect(objects.map((o) => o.name)).toEqual(["Ground"]);
    expect(objects[0].scale[0]).toBeCloseTo(BLOCKOUT_SET_GROUND_SIZE / 2, 6);
  });

  it("createSet refuses a timeline the caller cannot edit", async () => {
    const seq = await timeline();
    const caller = createCaller(makeCtx({ userId: "someone-else" }));
    await expect(
      caller.timeline.blockout.createSet({ timelineId: seq.id, name: "Set" })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("addModel merges a library model into the set under the set's id", async () => {
    const seq = await timeline();
    const caller = createCaller(makeCtx());
    const set = await caller.timeline.blockout.createSet({ timelineId: seq.id, name: "Set" });
    const model = await boxModel(USER_ID);
    const added = await caller.timeline.blockout.addModel({
      setId: set.id,
      modelId: model,
      name: "Chair.glb",
      position: [1, 0, -2]
    });
    expect(added).toEqual({ object: "Chair" });
    const chair = (await objectsOf(set.id)).find((o) => o.name === "Chair");
    expect(chair?.position).toEqual([1, 0, -2]);
  });

  it("addModel refuses a model the caller does not own", async () => {
    const seq = await timeline();
    const caller = createCaller(makeCtx());
    const set = await caller.timeline.blockout.createSet({ timelineId: seq.id, name: "Set" });
    const foreign = await boxModel("someone-else");
    await expect(
      caller.timeline.blockout.addModel({ setId: set.id, modelId: foreign, position: [0, 0, 0] })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("forShot answers null when no 3D clip is linked to the shot", async () => {
    const seq = await timeline();
    const caller = createCaller(makeCtx());
    await expect(
      caller.timeline.blockout.forShot({
        timelineId: seq.id,
        boardId: "b1",
        shotId: "s1",
        takesReferenceVideo: false
      })
    ).resolves.toBeNull();
  });

  it("forShot gives the camera move and take key without rendering for a model that takes no video", async () => {
    const seq = await timeline();
    const caller = createCaller(makeCtx());
    const set = await caller.timeline.blockout.createSet({ timelineId: seq.id, name: "Set" });
    const clip = {
      id: "c1",
      trackId: "v1",
      name: "Set",
      startMs: 0,
      durationMs: 4000,
      mediaType: "model3d",
      sourceType: "imported",
      status: "generated",
      locked: false,
      versions: [],
      currentAssetId: set.id,
      storyboardBoardId: "b1",
      storyboardShotId: "s1",
      model3dStyle: {
        camera: { mode: "free", position: [0, 1.6, 5], target: [0, 1, 0], rollDeg: 0, fovDeg: 37.8 },
        animation: { loop: true, speed: 1 },
        lighting: "studio",
        lightIntensity: 1,
        background: { transparent: false, color: "#7d828a" }
      }
    } as unknown as TimelineClip;
    seq.document = JSON.stringify({
      tracks: [{ id: "v1", name: "V1", type: "video", index: 0 }],
      clips: [clip],
      markers: []
    });
    await seq.save();

    const result = await caller.timeline.blockout.forShot({
      timelineId: seq.id,
      boardId: "b1",
      shotId: "s1",
      takesReferenceVideo: false
    });
    const revision = (await Asset.find(USER_ID, set.id))?.updated_at;
    expect(result).toEqual({
      clipId: "c1",
      cameraMove: describeModel3DCameraMove(clip),
      referenceHash: model3dBlockoutTakeKey(
        computeModel3DReferenceHash(
          clip,
          { fps: seq.fps, width: seq.width, height: seq.height },
          DEFAULT_MODEL3D_REFERENCE_PASS
        ),
        revision ?? undefined
      )
    });
  });
});
