import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ModelObserver,
  Storyboard,
  initTestDb
} from "@nodetool-ai/models";
import type { SceneClipClaim, Shot } from "@nodetool-ai/protocol";
import {
  storyboardDocument,
  type StoryboardDocumentSchema
} from "@nodetool-ai/protocol/api-schemas/storyboards.js";
import { saveDocument } from "../src/save.js";
import { storyboardModelInterfaces } from "../src/index.js";

const USER_ID = "user-1";

function makeShot(id: string, index: number, extra: Partial<Shot> = {}): Shot {
  return {
    type: "shot",
    id,
    index,
    action: `action ${index}`,
    status: "keyframe_ready",
    ...extra
  };
}

function makeWireDocument(
  shots: Shot[],
  extra: Partial<StoryboardDocumentSchema> = {}
): StoryboardDocumentSchema {
  return {
    screenplay: {
      type: "screenplay",
      id: "sp-1",
      title: "Original",
      shots
    },
    shots,
    brief: "Brief",
    style: "Cinematic",
    entityIds: [],
    look_preset_ids: [],
    aspectRatio: "16:9",
    setupStage: "done",
    genre: "drama",
    directorModel: null,
    imageModel: null,
    videoModel: { type: "video_model", id: "vid-1", provider: "fal_ai" },
    importSource: null,
    setupShotCount: 6,
    setupDirectedFrom: null,
    ...extra
  };
}

async function createBoardWithClaims(
  shots: Shot[],
  claims: SceneClipClaim[]
): Promise<Storyboard> {
  return Storyboard.create<Storyboard>({
    user_id: USER_ID,
    project_id: "default",
    name: "Original",
    document: JSON.stringify(
      makeWireDocument(shots, { scene_clip_claims: claims })
    )
  });
}

function readClaims(board: Storyboard): SceneClipClaim[] | undefined {
  const doc = board.toDocument();
  if (!("scene_clip_claims" in doc)) return undefined;
  return doc.scene_clip_claims as SceneClipClaim[] | undefined;
}

describe("storyboard save preserves server-owned scene_clip_claims", () => {
  beforeEach(() => {
    initTestDb();
  });

  afterEach(() => {
    ModelObserver.clear();
  });

  it("preserves active claims and clip_generating statuses when an editor autosave omits scene_clip_claims", async () => {
    const now = Date.now();
    const claim: SceneClipClaim = {
      claim_id: "claim-active",
      owner_shot_id: "s1",
      shot_ids: ["s1", "s2"],
      claimed_at: now - 10_000,
      lease_until: now + 300_000
    };
    const board = await createBoardWithClaims(
      [
        makeShot("s1", 0, { status: "clip_generating" }),
        makeShot("s2", 1, { status: "clip_generating" }),
        makeShot("s3", 2, { status: "keyframe_ready", action: "old action" })
      ],
      [claim]
    );

    // Editor-shaped save: omits scene_clip_claims, changes board title and an
    // unrelated shot, and carries StoryboardStore-normalized keyframe_ready on
    // the claimed shots.
    const editorDoc = makeWireDocument([
      makeShot("s1", 0, { status: "keyframe_ready" }),
      makeShot("s2", 1, { status: "keyframe_ready" }),
      makeShot("s3", 2, { status: "keyframe_ready", action: "edited action" })
    ]);

    const saved = await saveDocument({
      kind: "storyboard",
      id: board.id,
      userId: USER_ID,
      baseUpdatedAt: board.updated_at,
      body: {
        name: "Renamed Board",
        document: editorDoc
      }
    });

    const reloaded = (await Storyboard.findById(board.id))!;
    const doc = reloaded.toDocument();
    expect(saved.row.name).toBe("Renamed Board");
    expect(reloaded.name).toBe("Renamed Board");
    expect(readClaims(reloaded)).toEqual([claim]);
    expect(doc.shots.map((s) => s.status)).toEqual([
      "clip_generating",
      "clip_generating",
      "keyframe_ready"
    ]);
    expect(doc.screenplay?.shots.map((s) => s.status)).toEqual([
      "clip_generating",
      "clip_generating",
      "keyframe_ready"
    ]);
    expect(doc.shots[2]?.action).toBe("edited action");
  });

  it("drops expired claims while preserving still-active sibling claims", async () => {
    const now = Date.now();
    const expiredClaim: SceneClipClaim = {
      claim_id: "claim-expired",
      owner_shot_id: "s1",
      shot_ids: ["s1", "s2"],
      claimed_at: now - 600_000,
      lease_until: now - 1_000
    };
    const activeClaim: SceneClipClaim = {
      claim_id: "claim-live",
      owner_shot_id: "s3",
      shot_ids: ["s3", "s4"],
      claimed_at: now - 5_000,
      lease_until: now + 300_000
    };
    const board = await createBoardWithClaims(
      [
        makeShot("s1", 0, { status: "clip_generating" }),
        makeShot("s2", 1, { status: "clip_generating" }),
        makeShot("s3", 2, { status: "clip_generating" }),
        makeShot("s4", 3, { status: "clip_generating" })
      ],
      [expiredClaim, activeClaim]
    );

    await saveDocument({
      kind: "storyboard",
      id: board.id,
      userId: USER_ID,
      baseUpdatedAt: board.updated_at,
      body: {
        name: "Updated",
        document: makeWireDocument([
          makeShot("s1", 0, { status: "keyframe_ready" }),
          makeShot("s2", 1, { status: "keyframe_ready" }),
          makeShot("s3", 2, { status: "keyframe_ready" }),
          makeShot("s4", 3, { status: "keyframe_ready" })
        ])
      }
    });

    const reloaded = (await Storyboard.findById(board.id))!;
    expect(readClaims(reloaded)).toEqual([activeClaim]);
    expect(reloaded.toDocument().shots.map((s) => s.status)).toEqual([
      "keyframe_ready",
      "keyframe_ready",
      "clip_generating",
      "clip_generating"
    ]);
  });

  it("drops a preserved claim when either its owner shot or a follower shot is deleted", async () => {
    const now = Date.now();
    const claim: SceneClipClaim = {
      claim_id: "claim-1",
      owner_shot_id: "s1",
      shot_ids: ["s1", "s2"],
      claimed_at: now - 5_000,
      lease_until: now + 300_000
    };

    // Case 1: follower s2 deleted
    const boardFollowerDeleted = await createBoardWithClaims(
      [
        makeShot("s1", 0, { status: "clip_generating" }),
        makeShot("s2", 1, { status: "clip_generating" })
      ],
      [claim]
    );
    await saveDocument({
      kind: "storyboard",
      id: boardFollowerDeleted.id,
      userId: USER_ID,
      baseUpdatedAt: boardFollowerDeleted.updated_at,
      body: {
        document: makeWireDocument([
          makeShot("s1", 0, { status: "keyframe_ready" })
        ])
      }
    });
    const afterFollowerDelete = (await Storyboard.findById(
      boardFollowerDeleted.id
    ))!;
    expect(readClaims(afterFollowerDelete)).toBeUndefined();
    expect(afterFollowerDelete.toDocument().shots.map((s) => s.status)).toEqual(
      ["keyframe_ready"]
    );

    // Case 2: owner s1 deleted
    const boardOwnerDeleted = await createBoardWithClaims(
      [
        makeShot("s1", 0, { status: "clip_generating" }),
        makeShot("s2", 1, { status: "clip_generating" })
      ],
      [claim]
    );
    await saveDocument({
      kind: "storyboard",
      id: boardOwnerDeleted.id,
      userId: USER_ID,
      baseUpdatedAt: boardOwnerDeleted.updated_at,
      body: {
        document: makeWireDocument([
          makeShot("s2", 0, { status: "keyframe_ready" })
        ])
      }
    });
    const afterOwnerDelete = (await Storyboard.findById(boardOwnerDeleted.id))!;
    expect(readClaims(afterOwnerDelete)).toBeUndefined();
    expect(afterOwnerDelete.toDocument().shots.map((s) => s.status)).toEqual([
      "keyframe_ready"
    ]);
  });

  it("drops a preserved claim when owner_shot_id's active clip is replaced and keeps it when unchanged", async () => {
    const now = Date.now();
    const claim: SceneClipClaim = {
      claim_id: "claim-clip",
      owner_shot_id: "s1",
      shot_ids: ["s1", "s2"],
      claimed_at: now - 5_000,
      lease_until: now + 300_000
    };

    // Unchanged existing clip during re-render -> claim is preserved.
    const boardRerender = await createBoardWithClaims(
      [
        makeShot("s1", 0, {
          status: "clip_generating",
          clip: { type: "video", asset_id: "clip-old", uri: "asset://clip-old" }
        }),
        makeShot("s2", 1, { status: "clip_generating" })
      ],
      [claim]
    );
    const kept = await saveDocument({
      kind: "storyboard",
      id: boardRerender.id,
      userId: USER_ID,
      baseUpdatedAt: boardRerender.updated_at,
      body: {
        name: "Title While Rerendering",
        document: makeWireDocument([
          makeShot("s1", 0, {
            status: "keyframe_ready",
            clip: {
              type: "video",
              asset_id: "clip-old",
              uri: "asset://clip-old"
            }
          }),
          makeShot("s2", 1, { status: "keyframe_ready" })
        ])
      }
    });
    expect(readClaims(kept.row)).toEqual([claim]);
    expect(kept.row.toDocument().shots.map((s) => s.status)).toEqual([
      "clip_generating",
      "clip_generating"
    ]);

    // Replaced active clip on owner_shot_id -> claim is dropped cleanly.
    const replaced = await saveDocument({
      kind: "storyboard",
      id: boardRerender.id,
      userId: USER_ID,
      baseUpdatedAt: kept.revision.updatedAt,
      body: {
        document: makeWireDocument([
          makeShot("s1", 0, {
            status: "rendered",
            clip: {
              type: "video",
              asset_id: "clip-picked",
              uri: "asset://clip-picked"
            }
          }),
          makeShot("s2", 1, { status: "keyframe_ready" })
        ])
      }
    });
    expect(readClaims(replaced.row)).toBeUndefined();
    expect(replaced.row.toDocument().shots[0]?.clip?.asset_id).toBe(
      "clip-picked"
    );
    expect(replaced.row.toDocument().shots.map((s) => s.status)).toEqual([
      "rendered",
      "keyframe_ready"
    ]);
  });

  it("respects explicit scene_clip_claims from claim-aware callers and preserves via updateStoryboard", async () => {
    const now = Date.now();
    const claim: SceneClipClaim = {
      claim_id: "claim-explicit",
      owner_shot_id: "s1",
      shot_ids: ["s1", "s2"],
      claimed_at: now - 5_000,
      lease_until: now + 300_000
    };
    const board = await createBoardWithClaims(
      [
        makeShot("s1", 0, { status: "clip_generating" }),
        makeShot("s2", 1, { status: "clip_generating" })
      ],
      [claim]
    );

    const ifaces = storyboardModelInterfaces();
    const viaModel = await ifaces.updateStoryboard!({
      userId: USER_ID,
      id: board.id,
      name: "Saved Via Model Interface",
      baseUpdatedAt: board.updated_at,
      document: makeWireDocument([
        makeShot("s1", 0, { status: "keyframe_ready" }),
        makeShot("s2", 1, { status: "keyframe_ready" })
      ])
    });
    expect(viaModel).not.toBeNull();
    const mid = (await Storyboard.findById(board.id))!;
    expect(readClaims(mid)).toEqual([claim]);
    expect(mid.toDocument().shots.map((s) => s.status)).toEqual([
      "clip_generating",
      "clip_generating"
    ]);

    await saveDocument({
      kind: "storyboard",
      id: board.id,
      userId: USER_ID,
      baseUpdatedAt: mid.updated_at,
      body: {
        document: makeWireDocument(
          [
            makeShot("s1", 0, { status: "keyframe_ready" }),
            makeShot("s2", 1, { status: "keyframe_ready" })
          ],
          { scene_clip_claims: [] }
        )
      }
    });
    const cleared = (await Storyboard.findById(board.id))!;
    expect(readClaims(cleared)).toEqual([]);
    expect(cleared.toDocument().shots.map((s) => s.status)).toEqual([
      "keyframe_ready",
      "keyframe_ready"
    ]);
  });

  it("synchronizes screenplay.shots in raw persisted JSON when top-level shots already have clip_generating", async () => {
    const now = Date.now();
    const claim: SceneClipClaim = {
      claim_id: "claim-screenplay-sync",
      owner_shot_id: "s1",
      shot_ids: ["s1", "s2"],
      claimed_at: now - 10_000,
      lease_until: now + 300_000
    };
    const board = await createBoardWithClaims(
      [
        makeShot("s1", 0, { status: "clip_generating" }),
        makeShot("s2", 1, { status: "clip_generating" }),
        makeShot("s3", 2, { status: "keyframe_ready" })
      ],
      [claim]
    );

    const topLevelShots = [
      makeShot("s1", 0, { status: "clip_generating" }),
      makeShot("s2", 1, { status: "clip_generating" }),
      makeShot("s3", 2, { status: "keyframe_ready", action: "edited action" })
    ];
    const staleScreenplayShots = [
      makeShot("s1", 0, { status: "keyframe_ready" }),
      makeShot("s2", 1, { status: "keyframe_ready" }),
      makeShot("s3", 2, { status: "keyframe_ready", action: "edited action" })
    ];

    await saveDocument({
      kind: "storyboard",
      id: board.id,
      userId: USER_ID,
      baseUpdatedAt: board.updated_at,
      body: {
        name: "Synced Board",
        document: makeWireDocument(topLevelShots, {
          screenplay: {
            type: "screenplay",
            id: "sp-1",
            title: "Original",
            shots: staleScreenplayShots
          }
        })
      }
    });

    const reloaded = (await Storyboard.findById(board.id))!;
    const raw = storyboardDocument.parse(JSON.parse(reloaded.document));
    expect(raw.scene_clip_claims).toEqual([claim]);
    expect(raw.shots[0]?.status).toBe("clip_generating");
    expect(raw.shots[1]?.status).toBe("clip_generating");
    expect(raw.shots[2]?.status).toBe("keyframe_ready");
    expect(raw.screenplay?.shots[0]?.status).toBe("clip_generating");
    expect(raw.screenplay?.shots[1]?.status).toBe("clip_generating");
    expect(raw.screenplay?.shots[2]?.status).toBe("keyframe_ready");
  });
});
