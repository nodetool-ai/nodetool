import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initTestDb, ModelObserver, Storyboard } from "@nodetool-ai/models";
import type { SceneClipClaim, Shot } from "@nodetool-ai/protocol";
import { appRouter } from "../src/trpc/router.js";
import { createCallerFactory } from "../src/trpc/index.js";
import type { Context } from "../src/trpc/context.js";

const createCaller = createCallerFactory(appRouter);

function makeCtx(userId: string): Context {
  return {
    userId,
    registry: {} as never,
    apiOptions: { metadataRoots: [], registry: {} as never } as never,
    pythonBridge: {} as never,
    getPythonBridgeReady: () => false
  } as Context;
}

const caller = (userId = "user-1") => createCaller(makeCtx(userId));

function shot(id: string, index: number, extra: Partial<Shot> = {}): Shot {
  return {
    type: "shot",
    id,
    index,
    action: `shot ${index}`,
    status: "keyframe_ready",
    ...extra
  };
}

function editorDocument(shots: Shot[]) {
  return {
    screenplay: null,
    shots,
    brief: "",
    style: "",
    entityIds: [],
    look_preset_ids: [],
    aspectRatio: "16:9",
    setupStage: "done" as const,
    genre: "",
    directorModel: null,
    imageModel: null,
    videoModel: { type: "video_model", id: "vid-1", provider: "fal_ai" },
    importSource: null,
    setupShotCount: 6,
    setupDirectedFrom: null
  };
}

describe("storyboards.update server-owned scene_clip_claims preservation", () => {
  beforeEach(() => {
    initTestDb();
  });

  afterEach(() => {
    ModelObserver.clear();
    vi.restoreAllMocks();
  });

  it("preserves active claims across editor-shaped tRPC update and clears them on shot deletion or clip replacement", async () => {
    const now = Date.now();
    const claim: SceneClipClaim = {
      claim_id: "trpc-claim-1",
      owner_shot_id: "s1",
      shot_ids: ["s1", "s2"],
      claimed_at: now - 2_000,
      lease_until: now + 300_000
    };
    const board = await Storyboard.create<Storyboard>({
      user_id: "user-1",
      project_id: "default",
      name: "Untitled storyboard",
      document: JSON.stringify({
        ...editorDocument([
          shot("s1", 0, { status: "clip_generating" }),
          shot("s2", 1, { status: "clip_generating" })
        ]),
        scene_clip_claims: [claim]
      })
    });

    // Editor autosave changes board title and omits scene_clip_claims.
    const updated = await caller().storyboards.update({
      id: board.id,
      baseUpdatedAt: board.updated_at,
      name: "My Renamed Film",
      document: editorDocument([
        shot("s1", 0, { status: "keyframe_ready" }),
        shot("s2", 1, { status: "keyframe_ready" })
      ])
    });
    expect(updated.name).toBe("My Renamed Film");
    expect(updated.document.scene_clip_claims).toEqual([claim]);
    expect(updated.document.shots.map((s) => s.status)).toEqual([
      "clip_generating",
      "clip_generating"
    ]);

    // Replacing owner_shot_id's active clip clears the preserved claim.
    const replaced = await caller().storyboards.update({
      id: board.id,
      baseUpdatedAt: updated.updatedAt,
      name: "My Renamed Film",
      document: editorDocument([
        shot("s1", 0, {
          status: "rendered",
          clip: {
            type: "video",
            asset_id: "manual-clip-1",
            uri: "asset://manual-clip-1"
          }
        }),
        shot("s2", 1, { status: "keyframe_ready" })
      ])
    });
    expect(replaced.document.scene_clip_claims).toBeUndefined();
    expect(replaced.document.shots[0]?.clip?.asset_id).toBe("manual-clip-1");
    expect(replaced.document.shots.map((s) => s.status)).toEqual([
      "rendered",
      "keyframe_ready"
    ]);

    // Deleting a claimed shot also clears the preserved claim.
    const board2 = await Storyboard.create<Storyboard>({
      user_id: "user-1",
      project_id: "default",
      name: "Second Board",
      document: JSON.stringify({
        ...editorDocument([
          shot("s1", 0, { status: "clip_generating" }),
          shot("s2", 1, { status: "clip_generating" })
        ]),
        scene_clip_claims: [claim]
      })
    });
    const afterDelete = await caller().storyboards.update({
      id: board2.id,
      baseUpdatedAt: board2.updated_at,
      name: "Second Board",
      document: editorDocument([shot("s1", 0, { status: "keyframe_ready" })])
    });
    expect(afterDelete.document.scene_clip_claims).toBeUndefined();
    expect(afterDelete.document.shots.map((s) => s.status)).toEqual([
      "keyframe_ready"
    ]);
  });
});
