import { describe, it, expect, beforeEach, vi } from "vitest";
import { ProcessingContext } from "@nodetool-ai/runtime";
import {
  Asset,
  ModelObserver,
  Script,
  Storyboard,
  TimelineSequence,
  initTestDb
} from "@nodetool-ai/models";
import type {
  SceneClipClaim,
  SceneClipDirection,
  Shot
} from "@nodetool-ai/protocol";
import {
  ENTITY_METADATA_KEY,
  SCENE_CLIP_PROTECTED_ISSUE,
  productionRequirement
} from "@nodetool-ai/protocol";
import { withGenerationSeam } from "./_helpers/generation-seam.js";
import { createCapabilityRun, UNGATED } from "../src/capabilities/invoke.js";
import {
  SCENE_CLIP_LEASE_RENEW_INTERVAL_MS,
  SCENE_CLIP_LEASE_TTL_MS,
  createRenderStoryboardSceneClips,
  type SceneClipTimelineSyncGroup
} from "../src/capabilities/storyboard-scene-clips.js";
import { saveDocument } from "@nodetool-ai/document-services/save";
import type { StoryboardDocumentSchema } from "@nodetool-ai/protocol/api-schemas/storyboards.js";

const scheduleRealImmediate =
  typeof setImmediate === "function" ? setImmediate.bind(globalThis) : undefined;
const flushRealEventLoopTurn = (): Promise<void> =>
  new Promise((resolve) => {
    if (scheduleRealImmediate) {
      scheduleRealImmediate(resolve);
    } else {
      queueMicrotask(resolve);
    }
  });

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
const MP4 = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]);

function ctx() {
  const created: Array<{ id: string; bytes: Uint8Array }> = [];
  const context = {
    userId: "u1",
    runProviderPrediction: vi.fn(async (_request: unknown) => MP4),
    hasModelInterface: (name: string) => name === "createAsset",
    createAsset: vi.fn(
      async (args: {
        name: string;
        contentType: string;
        content: Uint8Array;
      }) => {
        const asset = await Asset.create<Asset>({
          user_id: "u1",
          name: args.name,
          content_type: args.contentType
        });
        created.push({ id: asset.id, bytes: args.content });
        return asset;
      }
    ),
    resolveAssetBytes: vi.fn(async (uri: string) => ({
      bytes: uri.includes("still")
        ? PNG
        : created.find((c) => uri.includes(c.id))?.bytes
    }))
  };
  return withGenerationSeam(context) as unknown as ProcessingContext & {
    runProviderPrediction: ReturnType<typeof vi.fn>;
  };
}

const shot = (id: string, index: number, extra: Partial<Shot> = {}): Shot => ({
  type: "shot",
  id,
  index,
  action: `action ${index}`,
  duration_seconds: 3,
  status: "keyframe_ready",
  keyframe: {
    type: "image",
    asset_id: `still-${id}`,
    uri: `asset://still-${id}`
  },
  ...extra
});

const makeBoard = (
  shots: Shot[],
  document: Record<string, unknown> = {}
): Promise<Storyboard> =>
  Storyboard.create<Storyboard>({
    user_id: "u1",
    project_id: "default",
    name: "Board",
    document: JSON.stringify({
      screenplay: null,
      shots,
      brief: "",
      style: "",
      entityIds: [],
      aspectRatio: "16:9",
      directorModel: null,
      imageModel: null,
      videoModel: { type: "video_model", id: "vid-1", provider: "fal_ai" },
      one_take: { prompt: "", reference_source: "stills" },
      ...document
    })
  });

interface SceneClipResultRow {
  shot_ids: string[];
  ok: boolean;
  asset_id?: string;
  waits_for_pick?: boolean;
  stale?: boolean;
  stale_reason?: string;
  generation_id?: string;
  duration_seconds?: number;
  error?: string;
}

interface Answer {
  rendered?: number;
  failed?: number;
  blocked: { shot_ids: string[]; blockers: string[] }[];
  skipped: { shot_ids: string[]; reason: string }[];
  single_shot_ids: string[];
  scene_clips?: { shot_ids: string[]; duration_seconds: number }[];
  results?: SceneClipResultRow[];
  timeline_id?: string | null;
  timeline_synced_shot_ids?: string[];
  timeline_reassembly_needed?: boolean;
  timeline_reassembly_shot_ids?: string[];
  error?: string;
}

const render = async (
  context: ProcessingContext,
  params: Record<string, unknown>
): Promise<Answer> =>
  (await createCapabilityRun({ context, gate: UNGATED }).invoke(
    "render_storyboard_scene_clips",
    params
  )) as Answer;

const assemble = async (
  context: ProcessingContext,
  storyboardId: string
): Promise<{ timeline_id: string }> =>
  (await createCapabilityRun({ context, gate: UNGATED }).invoke(
    "assemble_storyboard_timeline",
    { storyboard_id: storyboardId }
  )) as { timeline_id: string };

const read = async (id: string) =>
  (await Storyboard.findById(id))!.toDocument() as unknown as {
    shots: Shot[];
    scene_clips?: SceneClipDirection[];
    scene_clip_claims?: SceneClipClaim[];
  };

const mutateBoard = async (
  boardId: string,
  mutate: (doc: {
    shots: Shot[];
    scene_clips?: SceneClipDirection[];
    scene_clip_claims?: SceneClipClaim[];
    [key: string]: unknown;
  }) => void
): Promise<void> => {
  const row = await Storyboard.findById(boardId);
  if (!row) throw new Error(`Board ${boardId} not found`);
  const doc = row.toDocument() as unknown as {
    shots: Shot[];
    scene_clips?: SceneClipDirection[];
    scene_clip_claims?: SceneClipClaim[];
    [key: string]: unknown;
  };
  mutate(doc);
  const saved = await Storyboard.updateFieldsIfUnchanged(
    boardId,
    row.updated_at,
    { document: JSON.stringify(doc) }
  );
  if (!saved) throw new Error(`Failed to mutate board ${boardId}`);
};

describe("render_storyboard_scene_clips", () => {
  beforeEach(() => {
    initTestDb();
    ModelObserver.clear();
  });

  it("renders a group once and covers the other shots with its windows", async () => {
    const board = await makeBoard([
      shot("s1", 0),
      shot("s2", 1),
      shot("s3", 2, { scene_id: "other" })
    ]);
    const context = ctx();

    const answer = await render(context, { storyboard_id: board.id });

    expect(answer).toMatchObject({
      rendered: 1,
      blocked: [],
      single_shot_ids: ["s3"]
    });
    expect(context.runProviderPrediction).toHaveBeenCalledTimes(1);
    const doc = await read(board.id);
    const [first, second] = doc.shots;
    expect(first.clip?.asset_id).toBeTruthy();
    expect(second.covered_by).toEqual({
      shot_id: "s1",
      start_seconds: 3,
      end_seconds: 6
    });
    expect(doc.scene_clips?.map((clip) => clip.shot_ids)).toEqual([
      ["s1", "s2"]
    ]);

    const again = await render(context, { storyboard_id: board.id });
    expect(again.rendered).toBe(0);
    expect(again.skipped).toEqual([
      { shot_ids: ["s1", "s2"], reason: "rendered" }
    ]);
    expect(context.runProviderPrediction).toHaveBeenCalledTimes(1);
  });

  it("renders a new take beside the clip in the film", async () => {
    const board = await makeBoard([shot("s1", 0), shot("s2", 1)]);
    const context = ctx();
    await render(context, { storyboard_id: board.id });
    const before = (await read(board.id)).shots;

    const answer = await render(context, {
      storyboard_id: board.id,
      targets: ["s2"],
      direction: "The clock lies flat."
    });

    expect(answer).toMatchObject({ rendered: 1, blocked: [] });
    const request = context.runProviderPrediction.mock.calls[1][0] as {
      params: { prompt: string };
    };
    expect(request.params.prompt).toContain("The clock lies flat.");
    const [first, second] = (await read(board.id)).shots;
    expect(first.clip?.asset_id).toBe(before[0].clip?.asset_id);
    expect(second.covered_by).toEqual(before[1].covered_by);
    expect(first.clip_versions).toHaveLength(2);
    expect(first.clip_versions?.[0]?.waits_for_pick).toBeUndefined();
    expect(first.clip_versions?.[1]).toMatchObject({
      take: {
        from_asset_id: before[0].clip?.asset_id,
        direction: "The clock lies flat."
      },
      covers: [{ shot_id: "s1" }, { shot_id: "s2" }],
      waits_for_pick: true
    });
  });

  it("refuses a direction without a rendered clip to take again", async () => {
    const board = await makeBoard([shot("s1", 0), shot("s2", 1)]);
    const context = ctx();
    const answer = await render(context, {
      storyboard_id: board.id,
      targets: ["s1"],
      direction: "Slower."
    });
    expect(answer).toMatchObject({ error: expect.stringContaining("direction") });
    expect(context.runProviderPrediction).not.toHaveBeenCalled();
  });

  it("plans without spending on a dry run", async () => {
    const board = await makeBoard([shot("s1", 0), shot("s2", 1)]);
    const context = ctx();

    const answer = await render(context, {
      storyboard_id: board.id,
      dry_run: true
    });

    expect(answer.scene_clips).toMatchObject([
      { shot_ids: ["s1", "s2"], duration_seconds: 6 }
    ]);
    expect(context.runProviderPrediction).not.toHaveBeenCalled();
  });

  const noChoice = { one_take: undefined };
  const entitiesChoice = {
    one_take: { prompt: "", reference_source: "entities" }
  };
  const noStill = { keyframe: null, status: "planned" as const };

  it("sends the stills when nothing is chosen and no entity has an image", async () => {
    const board = await makeBoard([shot("s1", 0), shot("s2", 1)], noChoice);
    const context = ctx();

    const answer = await render(context, { storyboard_id: board.id });

    expect(answer).toMatchObject({ rendered: 1, blocked: [] });
  });

  it("keeps an explicit entities choice blocked", async () => {
    const board = await makeBoard(
      [shot("s1", 0), shot("s2", 1)],
      entitiesChoice
    );
    const context = ctx();

    const answer = await render(context, { storyboard_id: board.id });

    expect(answer.blocked[0]?.blockers).toEqual([
      "Give an entity on the board a reference image first."
    ]);
    expect(context.runProviderPrediction).not.toHaveBeenCalled();
  });

  it("names both ways out when there is no image at all", async () => {
    const board = await makeBoard(
      [shot("s1", 0, noStill), shot("s2", 1, noStill)],
      noChoice
    );
    const context = ctx();

    const answer = await render(context, { storyboard_id: board.id });

    expect(answer.blocked).toEqual([
      {
        shot_ids: ["s1", "s2"],
        blockers: [
          "Render stills for these shots, or give a cast or location entity a reference image."
        ]
      }
    ]);
    expect(context.runProviderPrediction).not.toHaveBeenCalled();
  });

  it("renders audio-timed shots at their takes' length", async () => {
    const script = await Script.create<Script>({
      user_id: "u1",
      project_id: "default",
      name: "Script",
      document: JSON.stringify({
        cast: [],
        sections: [
          {
            id: "sec",
            title: "",
            lines: [
              {
                id: "l1",
                speakerId: "sp",
                text: "hello",
                currentTakeId: "t",
                takes: [
                  {
                    id: "t",
                    assetId: "audio",
                    durationMs: 4200,
                    words: [],
                    textSnapshot: "hello",
                    voiceSnapshot: null,
                    createdAt: "2026-01-01T00:00:00.000Z"
                  }
                ]
              }
            ]
          }
        ]
      })
    });
    const board = await makeBoard(
      [shot("s1", 0, { script_line_ids: ["l1"] }), shot("s2", 1)],
      {
        screenplay: {
          type: "screenplay",
          id: "sp",
          title: "",
          script_id: script.id,
          shots: []
        }
      }
    );

    const answer = await render(ctx(), {
      storyboard_id: board.id,
      dry_run: true
    });

    expect(answer.scene_clips).toMatchObject([{ duration_seconds: 8 }]);
  });

  // ── F8: stale plan validation at landing ────────────────────────────────

  it("F8: preserves paid clip as inactive candidate when automatic group is split mid-render", async () => {
    const board = await makeBoard([shot("s1", 0), shot("s2", 1)]);
    const context = ctx();
    context.runProviderPrediction.mockImplementationOnce(async () => {
      await mutateBoard(board.id, (doc) => {
        doc.scene_clips = [
          { id: "split-1", prompt: "", shot_ids: ["s1"] },
          { id: "split-2", prompt: "", shot_ids: ["s2"] }
        ];
      });
      return MP4;
    });

    const answer = await render(context, { storyboard_id: board.id });

    expect(answer.rendered).toBe(1);
    expect(answer.results?.[0]).toMatchObject({
      shot_ids: ["s1", "s2"],
      ok: true,
      waits_for_pick: true,
      stale: true
    });
    expect(answer.results?.[0]?.stale_reason).toBeTruthy();
    const doc = await read(board.id);
    const [first, second] = doc.shots;
    expect(first.clip).toBeUndefined();
    expect(first.status).toBe("keyframe_ready");
    expect(first.clip_versions).toHaveLength(1);
    expect(first.clip_versions?.[0]).toMatchObject({
      asset_id: answer.results?.[0]?.asset_id,
      waits_for_pick: true
    });
    expect(second.covered_by).toBeUndefined();
    expect(doc.scene_clips).toEqual([
      { id: "split-1", prompt: "", shot_ids: ["s1"] },
      { id: "split-2", prompt: "", shot_ids: ["s2"] }
    ]);
  });

  it("F8: preserves paid clip as inactive candidate when saved group is resized mid-render", async () => {
    const board = await makeBoard([shot("s1", 0), shot("s2", 1), shot("s3", 2)], {
      scene_clips: [{ id: "clip-1", prompt: "", shot_ids: ["s1", "s2", "s3"] }]
    });
    const context = ctx();
    context.runProviderPrediction.mockImplementationOnce(async () => {
      await mutateBoard(board.id, (doc) => {
        doc.scene_clips = [
          { id: "clip-1", prompt: "", shot_ids: ["s1", "s2"] },
          { id: "clip-2", prompt: "", shot_ids: ["s3"] }
        ];
      });
      return MP4;
    });

    const answer = await render(context, { storyboard_id: board.id });

    expect(answer.results?.[0]).toMatchObject({
      ok: true,
      waits_for_pick: true,
      stale: true
    });
    const doc = await read(board.id);
    expect(doc.shots[0].clip).toBeUndefined();
    expect(doc.shots[0].clip_versions).toHaveLength(1);
    expect(doc.shots[1].covered_by).toBeUndefined();
    expect(doc.shots[2].covered_by).toBeUndefined();
    expect(doc.scene_clips).toEqual([
      { id: "clip-1", prompt: "", shot_ids: ["s1", "s2"] },
      { id: "clip-2", prompt: "", shot_ids: ["s3"] }
    ]);
  });

  it("F8: preserves paid clip as inactive candidate when shots are reordered mid-render", async () => {
    const board = await makeBoard([shot("s1", 0), shot("s2", 1)]);
    const context = ctx();
    context.runProviderPrediction.mockImplementationOnce(async () => {
      await mutateBoard(board.id, (doc) => {
        doc.shots = [
          { ...doc.shots[1], index: 0 },
          { ...doc.shots[0], index: 1 }
        ];
      });
      return MP4;
    });

    const answer = await render(context, { storyboard_id: board.id });

    expect(answer.results?.[0]).toMatchObject({
      ok: true,
      waits_for_pick: true,
      stale: true
    });
    const doc = await read(board.id);
    const owner = doc.shots.find((item) => item.id === "s1");
    const follower = doc.shots.find((item) => item.id === "s2");
    expect(owner?.clip).toBeUndefined();
    expect(owner?.clip_versions).toHaveLength(1);
    expect(follower?.covered_by).toBeUndefined();
    expect(doc.scene_clips).toBeUndefined();
  });

  it("F8: preserves paid clip as inactive candidate when a shot moves to another scene mid-render", async () => {
    const board = await makeBoard([
      shot("s1", 0, { scene_id: "scene-1" }),
      shot("s2", 1, { scene_id: "scene-1" })
    ]);
    const context = ctx();
    context.runProviderPrediction.mockImplementationOnce(async () => {
      await mutateBoard(board.id, (doc) => {
        doc.shots[1] = { ...doc.shots[1], scene_id: "scene-2" };
      });
      return MP4;
    });

    const answer = await render(context, { storyboard_id: board.id });

    expect(answer.results?.[0]).toMatchObject({
      ok: true,
      waits_for_pick: true,
      stale: true
    });
    const doc = await read(board.id);
    expect(doc.shots[0].clip).toBeUndefined();
    expect(doc.shots[0].clip_versions).toHaveLength(1);
    expect(doc.shots[1].covered_by).toBeUndefined();
    expect(doc.scene_clips).toBeUndefined();
  });

  it("F8: preserves paid clip as inactive candidate when whole group moves to another scene mid-render", async () => {
    const board = await makeBoard([
      shot("s1", 0, { scene_id: "scene-1" }),
      shot("s2", 1, { scene_id: "scene-1" })
    ]);
    const context = ctx();
    context.runProviderPrediction.mockImplementationOnce(async () => {
      await mutateBoard(board.id, (doc) => {
        doc.shots = doc.shots.map((item) => ({
          ...item,
          scene_id: "scene-2"
        }));
      });
      return MP4;
    });

    const answer = await render(context, { storyboard_id: board.id });

    expect(answer.results?.[0]).toMatchObject({
      ok: true,
      waits_for_pick: true,
      stale: true
    });
    const doc = await read(board.id);
    expect(doc.shots[0].clip).toBeUndefined();
    expect(doc.shots[0].clip_versions).toHaveLength(1);
    expect(doc.shots[1].covered_by).toBeUndefined();
    expect(doc.scene_clips).toBeUndefined();
  });

  it("F8: preserves paid clip as inactive candidate when a follower gets its own clip or duration changes mid-render", async () => {
    const board = await makeBoard([shot("s1", 0), shot("s2", 1)]);
    const context = ctx();
    const newerClip = {
      type: "video" as const,
      asset_id: "standalone-s2",
      uri: "asset://standalone-s2"
    };
    context.runProviderPrediction.mockImplementationOnce(async () => {
      await mutateBoard(board.id, (doc) => {
        doc.shots[1] = {
          ...doc.shots[1],
          clip: newerClip,
          clip_versions: [newerClip],
          status: "rendered"
        };
      });
      return MP4;
    });

    const answer = await render(context, { storyboard_id: board.id });

    expect(answer.results?.[0]).toMatchObject({
      ok: true,
      waits_for_pick: true,
      stale: true
    });
    const doc = await read(board.id);
    expect(doc.shots[0].clip).toBeUndefined();
    expect(doc.shots[0].clip_versions).toHaveLength(1);
    expect(doc.shots[1].clip?.asset_id).toBe("standalone-s2");
    expect(doc.shots[1].covered_by).toBeUndefined();
    expect(doc.scene_clips).toBeUndefined();
  });

  // ── F9: new takes never auto-select even if owner.clip disappeared ──────

  it("F9: keeps a new take inactive when owner.clip is cleared mid-render", async () => {
    const board = await makeBoard([shot("s1", 0), shot("s2", 1)]);
    const context = ctx();
    await render(context, { storyboard_id: board.id });
    const assembled = await assemble(context, board.id);
    const beforeTimeline = (
      await TimelineSequence.findById(assembled.timeline_id)
    )!.toDocument();

    context.runProviderPrediction.mockImplementationOnce(async () => {
      await mutateBoard(board.id, (doc) => {
        doc.shots[0] = {
          ...doc.shots[0],
          clip: null,
          status: "keyframe_ready"
        };
        doc.shots[1] = {
          ...doc.shots[1],
          covered_by: null,
          status: "keyframe_ready"
        };
        doc.scene_clips = [{ id: "split-1", prompt: "", shot_ids: ["s1"] }];
      });
      return MP4;
    });

    const answer = await render(context, {
      storyboard_id: board.id,
      targets: ["s2"],
      direction: "Hold wider on the clock."
    });

    expect(answer.rendered).toBe(1);
    expect(answer.results?.[0]).toMatchObject({
      ok: true,
      waits_for_pick: true
    });
    expect(answer.timeline_synced_shot_ids).toBeUndefined();

    const doc = await read(board.id);
    expect(doc.shots[0].clip).toBeNull();
    expect(doc.shots[0].status).toBe("keyframe_ready");
    expect(doc.shots[0].clip_versions).toHaveLength(2);
    expect(doc.shots[0].clip_versions?.[1]).toMatchObject({
      asset_id: answer.results?.[0]?.asset_id,
      take: { direction: "Hold wider on the clock." },
      waits_for_pick: true
    });
    expect(doc.shots[1].covered_by).toBeNull();
    expect(doc.scene_clips).toEqual([
      { id: "split-1", prompt: "", shot_ids: ["s1"] }
    ]);

    const afterTimeline = (
      await TimelineSequence.findById(assembled.timeline_id)
    )!.toDocument();
    expect(afterTimeline.clips).toEqual(beforeTimeline.clips);
  });

  it("F9: keeps a new take inactive when owner becomes covered by another shot mid-render", async () => {
    const board = await makeBoard([
      shot("s0", 0),
      shot("s1", 1),
      shot("s2", 2)
    ], {
      scene_clips: [
        { id: "single-s0", prompt: "", shot_ids: ["s0"] },
        { id: "pair-12", prompt: "", shot_ids: ["s1", "s2"] }
      ]
    });
    const context = ctx();
    await render(context, {
      storyboard_id: board.id,
      targets: ["s1", "s2"]
    });
    const externalCoverage = {
      shot_id: "s0",
      start_seconds: 3,
      end_seconds: 6
    };

    context.runProviderPrediction.mockImplementationOnce(async () => {
      await mutateBoard(board.id, (doc) => {
        doc.shots[0] = {
          ...doc.shots[0],
          clip: {
            type: "video",
            asset_id: "s0-clip",
            uri: "asset://s0-clip"
          },
          status: "rendered"
        };
        doc.shots[1] = {
          ...doc.shots[1],
          clip: null,
          covered_by: externalCoverage,
          status: "rendered"
        };
      });
      return MP4;
    });

    const answer = await render(context, {
      storyboard_id: board.id,
      targets: ["s1"],
      direction: "Warmer backlight."
    });

    expect(answer.results?.[0]).toMatchObject({
      ok: true,
      waits_for_pick: true
    });
    const doc = await read(board.id);
    expect(doc.shots[1].clip).toBeNull();
    expect(doc.shots[1].covered_by).toEqual(externalCoverage);
    expect(doc.shots[1].clip_versions).toHaveLength(2);
    expect(doc.shots[1].clip_versions?.[1]).toMatchObject({
      asset_id: answer.results?.[0]?.asset_id,
      take: { direction: "Warmer backlight." },
      waits_for_pick: true
    });
  });

  // ── F10: timeline sync covers owner and every covered shot ──────────────

  it("F10: updates both owner and covered shots on an assembled timeline when replacing a scene clip", async () => {
    const board = await makeBoard([shot("s1", 0), shot("s2", 1)]);
    const context = ctx();
    const first = await render(context, { storyboard_id: board.id });
    const firstAssetId = first.results?.[0]?.asset_id;
    expect(firstAssetId).toBeTruthy();

    const assembled = await assemble(context, board.id);
    const beforeClips = (
      await TimelineSequence.findById(assembled.timeline_id)
    )!.toDocument().clips;
    expect(
      beforeClips.filter((clip) => clip.storyboardShotId === "s2").length
    ).toBeGreaterThan(0);

    const replacement = await render(context, {
      storyboard_id: board.id,
      targets: ["s1", "s2"]
    });
    const newAssetId = replacement.results?.[0]?.asset_id;
    expect(newAssetId).toBeTruthy();
    expect(newAssetId).not.toBe(firstAssetId);
    expect(replacement.timeline_id).toBe(assembled.timeline_id);
    expect(replacement.timeline_synced_shot_ids).toEqual(["s1", "s2"]);
    expect(replacement.timeline_reassembly_needed).toBeUndefined();

    const afterClips = (
      await TimelineSequence.findById(assembled.timeline_id)
    )!.toDocument().clips;
    const s1Clips = afterClips.filter((clip) => clip.storyboardShotId === "s1");
    const s2Clips = afterClips.filter((clip) => clip.storyboardShotId === "s2");
    expect(s1Clips.length).toBeGreaterThan(0);
    expect(s2Clips.length).toBeGreaterThan(0);
    expect(s1Clips.every((clip) => clip.currentAssetId === newAssetId)).toBe(
      true
    );
    expect(s2Clips.every((clip) => clip.currentAssetId === newAssetId)).toBe(
      true
    );
    expect(
      s1Clips.every((clip) => clip.inPointMs === 0 && clip.outPointMs === 3000)
    ).toBe(true);
    expect(
      s2Clips.every(
        (clip) => clip.inPointMs === 3000 && clip.outPointMs === 6000
      )
    ).toBe(true);
  });

  it("F10: flags timeline reassembly needed without partial retargeting when shot durations change", async () => {
    const board = await makeBoard([shot("s1", 0), shot("s2", 1)]);
    const context = ctx();
    const first = await render(context, { storyboard_id: board.id });
    const firstAssetId = first.results?.[0]?.asset_id;
    const assembled = await assemble(context, board.id);

    await mutateBoard(board.id, (doc) => {
      doc.shots[0] = { ...doc.shots[0], duration_seconds: 4 };
      doc.shots[1] = { ...doc.shots[1], duration_seconds: 4 };
    });

    const replacement = await render(context, {
      storyboard_id: board.id,
      targets: ["s1", "s2"]
    });

    expect(replacement.rendered).toBe(1);
    expect(replacement.timeline_id).toBe(assembled.timeline_id);
    expect(replacement.timeline_synced_shot_ids).toBeUndefined();
    expect(replacement.timeline_reassembly_needed).toBe(true);
    expect(replacement.timeline_reassembly_shot_ids).toEqual(
      expect.arrayContaining(["s1", "s2"])
    );

    const afterClips = (
      await TimelineSequence.findById(assembled.timeline_id)
    )!.toDocument().clips;
    expect(
      afterClips
        .filter(
          (clip) =>
            clip.storyboardShotId === "s1" || clip.storyboardShotId === "s2"
        )
        .every((clip) => clip.currentAssetId === firstAssetId)
    ).toBe(true);
  });

  it("F10: flags timeline reassembly needed when a replacement drops a previously covered shot still on the timeline", async () => {
    const board = await makeBoard([
      shot("s1", 0),
      shot("s2", 1),
      shot("s3", 2)
    ]);
    const context = ctx();
    const first = await render(context, { storyboard_id: board.id });
    const firstAssetId = first.results?.[0]?.asset_id;
    const assembled = await assemble(context, board.id);

    await mutateBoard(board.id, (doc) => {
      doc.scene_clips = [
        { id: "pair-12", prompt: "", shot_ids: ["s1", "s2"] },
        { id: "single-3", prompt: "", shot_ids: ["s3"] }
      ];
    });

    const replacement = await render(context, {
      storyboard_id: board.id,
      targets: ["s1", "s2"]
    });

    const doc = await read(board.id);
    expect(doc.shots[2].covered_by).toBeNull();
    expect(replacement.timeline_id).toBe(assembled.timeline_id);
    expect(replacement.timeline_synced_shot_ids).toBeUndefined();
    expect(replacement.timeline_reassembly_needed).toBe(true);
    expect(replacement.timeline_reassembly_shot_ids).toEqual(
      expect.arrayContaining(["s1", "s2", "s3"])
    );

    const afterClips = (
      await TimelineSequence.findById(assembled.timeline_id)
    )!.toDocument().clips;
    expect(
      afterClips
        .filter((clip) => clip.storyboardShotId === "s1")
        .every((clip) => clip.currentAssetId === firstAssetId)
    ).toBe(true);
  });

  it("F10: flags timeline reassembly needed when a newly covered shot is absent from the assembled timeline", async () => {
    const board = await makeBoard([
      shot("s1", 0, {
        clip: { type: "video", asset_id: "old-s1", uri: "asset://old-s1" },
        status: "rendered"
      }),
      shot("s2", 1, { keyframe: null, status: "planned" })
    ]);
    const context = ctx();
    const assembled = await assemble(context, board.id);

    await mutateBoard(board.id, (doc) => {
      doc.shots[1] = {
        ...doc.shots[1],
        keyframe: {
          type: "image",
          asset_id: "still-s2",
          uri: "asset://still-s2"
        },
        status: "keyframe_ready"
      };
    });

    const replacement = await render(context, {
      storyboard_id: board.id,
      targets: ["s1", "s2"]
    });

    expect(replacement.rendered).toBe(1);
    expect(replacement.timeline_id).toBe(assembled.timeline_id);
    expect(replacement.timeline_synced_shot_ids).toBeUndefined();
    expect(replacement.timeline_reassembly_needed).toBe(true);
    expect(replacement.timeline_reassembly_shot_ids).toEqual(
      expect.arrayContaining(["s1", "s2"])
    );

    const afterClips = (
      await TimelineSequence.findById(assembled.timeline_id)
    )!.toDocument().clips;
    expect(
      afterClips
        .filter((clip) => clip.storyboardShotId === "s1")
        .every((clip) => clip.currentAssetId === "old-s1")
    ).toBe(true);
  });

  it("F10: never retargets a covered shot to the new asset with a stale 0..3s window", async () => {
    const board = await makeBoard([
      shot("s1", 0, {
        clip: { type: "video", asset_id: "old-s1", uri: "asset://old-s1" },
        status: "rendered"
      }),
      shot("s2", 1, {
        clip: { type: "video", asset_id: "old-s2", uri: "asset://old-s2" },
        status: "rendered"
      })
    ]);
    const context = ctx();
    const assembled = await assemble(context, board.id);

    const replacement = await render(context, {
      storyboard_id: board.id,
      targets: ["s1", "s2"]
    });
    const newAssetId = replacement.results?.[0]?.asset_id;
    expect(newAssetId).toBeTruthy();

    const afterClips = (
      await TimelineSequence.findById(assembled.timeline_id)
    )!.toDocument().clips;
    const s2Clips = afterClips.filter((clip) => clip.storyboardShotId === "s2");
    expect(s2Clips.length).toBeGreaterThan(0);

    if (replacement.timeline_reassembly_needed) {
      expect(replacement.timeline_synced_shot_ids).toBeUndefined();
      expect(s2Clips.every((clip) => clip.currentAssetId === "old-s2")).toBe(
        true
      );
    } else {
      expect(replacement.timeline_synced_shot_ids).toEqual(["s1", "s2"]);
      expect(
        s2Clips.every(
          (clip) =>
            clip.currentAssetId === newAssetId &&
            clip.inPointMs === 3000 &&
            clip.outPointMs === 6000
        )
      ).toBe(true);
    }
  });

  it("F8: lands concurrent disjoint groups actively without false stale conflicts", async () => {
    const board = await makeBoard([
      shot("s1", 0, { scene_id: "scene-a" }),
      shot("s2", 1, { scene_id: "scene-a" }),
      shot("s3", 2, { scene_id: "scene-b" }),
      shot("s4", 3, { scene_id: "scene-b" })
    ]);
    const context = ctx();

    const answer = await render(context, {
      storyboard_id: board.id,
      concurrency: 2
    });

    expect(answer.rendered).toBe(2);
    expect(answer.results?.every((row) => row.ok && !row.stale)).toBe(true);
    const doc = await read(board.id);
    expect(doc.shots[0].clip?.asset_id).toBeTruthy();
    expect(doc.shots[1].covered_by?.shot_id).toBe("s1");
    expect(doc.shots[2].clip?.asset_id).toBeTruthy();
    expect(doc.shots[3].covered_by?.shot_id).toBe("s3");
    expect(doc.scene_clips?.map((clip) => clip.shot_ids)).toEqual(
      expect.arrayContaining([
        ["s1", "s2"],
        ["s3", "s4"]
      ])
    );
  });

  it("F8: preserves paid clip as inactive candidate without syncing timeline when shot duration changes mid-render", async () => {
    const board = await makeBoard([shot("s1", 0), shot("s2", 1)]);
    const context = ctx();
    const initial = await render(context, { storyboard_id: board.id });
    const initialAssetId = initial.results?.[0]?.asset_id;
    const assembled = await assemble(context, board.id);

    context.runProviderPrediction.mockImplementationOnce(async () => {
      await mutateBoard(board.id, (doc) => {
        doc.shots[0] = { ...doc.shots[0], duration_seconds: 5 };
      });
      return MP4;
    });

    const answer = await render(context, {
      storyboard_id: board.id,
      targets: ["s1", "s2"]
    });

    expect(answer.results?.[0]).toMatchObject({
      ok: true,
      waits_for_pick: true,
      stale: true
    });
    expect(answer.timeline_synced_shot_ids).toBeUndefined();
    expect(answer.timeline_reassembly_needed).toBeUndefined();

    const doc = await read(board.id);
    expect(doc.shots[0].clip?.asset_id).toBe(initialAssetId);
    expect(doc.shots[0].clip_versions).toHaveLength(2);
    expect(doc.shots[1].covered_by).toEqual({
      shot_id: "s1",
      start_seconds: 3,
      end_seconds: 6
    });

    const timelineClips = (
      await TimelineSequence.findById(assembled.timeline_id)
    )!.toDocument().clips;
    expect(
      timelineClips
        .filter(
          (clip) =>
            clip.storyboardShotId === "s1" || clip.storyboardShotId === "s2"
        )
        .every((clip) => clip.currentAssetId === initialAssetId)
    ).toBe(true);
  });

  it("F10: passes every affected shot and its sourceWindow to syncSceneClipsToTimeline", async () => {
    const board = await makeBoard([
      shot("s1", 0, { duration_seconds: 3 }),
      shot("s2", 1, { duration_seconds: 3 }),
      shot("s3", 2, { duration_seconds: 4 })
    ]);
    const context = ctx();
    const capturedGroups: SceneClipTimelineSyncGroup[] = [];
    const capability = createRenderStoryboardSceneClips({
      loadBoard: async (_run, storyboardId) => {
        const row = await Storyboard.findById(String(storyboardId));
        if (!row) return { error: "not found" };
        return { row, doc: row.toDocument() };
      },
      loadBoardEntities: async () => [],
      modelOverrides: () => ({}),
      selectShots: (shots) => [...shots].sort((a, b) => a.index - b.index),
      shotHasPicture: () => false,
      scriptLines: async () => new Map(),
      syncSceneClipsToTimeline: async (_ctx, _row, groups) => {
        capturedGroups.push(...groups);
        return {
          syncedShotIds: groups.flatMap((group) =>
            group.outcomes.map((outcome) => outcome.shotId)
          ),
          reassemblyNeeded: false,
          reassemblyShotIds: []
        };
      }
    });

    const answer = (await capability.impl(
      createCapabilityRun({ context, gate: UNGATED }),
      { storyboard_id: board.id }
    )) as Answer;

    expect(answer.rendered).toBe(1);
    const assetId = answer.results?.[0]?.asset_id;
    expect(capturedGroups).toHaveLength(1);
    expect(capturedGroups[0]?.uncoveredShotIds).toEqual([]);
    expect(capturedGroups[0]?.outcomes).toEqual([
      expect.objectContaining({
        shotId: "s1",
        ok: true,
        kind: "clip",
        assetId,
        sourceWindow: { startSeconds: 0, endSeconds: 3 }
      }),
      expect.objectContaining({
        shotId: "s2",
        ok: true,
        kind: "clip",
        assetId,
        sourceWindow: { startSeconds: 3, endSeconds: 6 }
      }),
      expect.objectContaining({
        shotId: "s3",
        ok: true,
        kind: "clip",
        assetId,
        sourceWindow: { startSeconds: 6, endSeconds: 10 }
      })
    ]);
  });

  it("F8/F9: preserves paid clip as inactive candidate with waits_for_pick when owner active clip is cleared mid-render", async () => {
    const board = await makeBoard([shot("s1", 0), shot("s2", 1)]);
    const context = ctx();
    const initial = await render(context, { storyboard_id: board.id });
    const initialAssetId = initial.results?.[0]?.asset_id;
    expect(initialAssetId).toBeTruthy();
    const assembled = await assemble(context, board.id);

    context.runProviderPrediction.mockImplementationOnce(async () => {
      await mutateBoard(board.id, (doc) => {
        doc.shots[0] = {
          ...doc.shots[0],
          clip: null,
          status: "keyframe_ready"
        };
      });
      return MP4;
    });

    const answer = await render(context, {
      storyboard_id: board.id,
      targets: ["s1", "s2"]
    });

    expect(answer.rendered).toBe(1);
    expect(answer.results?.[0]).toMatchObject({
      shot_ids: ["s1", "s2"],
      ok: true,
      waits_for_pick: true,
      stale: true
    });
    expect(answer.results?.[0]?.stale_reason).toContain("cleared");
    expect(answer.timeline_synced_shot_ids).toBeUndefined();
    expect(answer.timeline_id).toBeUndefined();

    const doc = await read(board.id);
    expect(doc.shots[0].clip).toBeNull();
    expect(doc.shots[0].status).toBe("keyframe_ready");
    expect(doc.shots[0].clip_versions).toHaveLength(2);
    expect(doc.shots[0].clip_versions?.[1]).toMatchObject({
      asset_id: answer.results?.[0]?.asset_id,
      waits_for_pick: true
    });

    const timelineClips = (
      await TimelineSequence.findById(assembled.timeline_id)
    )!.toDocument().clips;
    expect(
      timelineClips
        .filter(
          (clip) =>
            clip.storyboardShotId === "s1" || clip.storyboardShotId === "s2"
        )
        .every((clip) => clip.currentAssetId === initialAssetId)
    ).toBe(true);
  });

  it("F8/F9: preserves paid clip as inactive candidate with waits_for_pick when follower coverage is cleared mid-render", async () => {
    const board = await makeBoard([shot("s1", 0), shot("s2", 1)]);
    const context = ctx();
    const initial = await render(context, { storyboard_id: board.id });
    const initialAssetId = initial.results?.[0]?.asset_id;
    expect(initialAssetId).toBeTruthy();
    const assembled = await assemble(context, board.id);

    context.runProviderPrediction.mockImplementationOnce(async () => {
      await mutateBoard(board.id, (doc) => {
        doc.shots[1] = {
          ...doc.shots[1],
          covered_by: null,
          status: "keyframe_ready"
        };
      });
      return MP4;
    });

    const answer = await render(context, {
      storyboard_id: board.id,
      targets: ["s1", "s2"]
    });

    expect(answer.rendered).toBe(1);
    expect(answer.results?.[0]).toMatchObject({
      shot_ids: ["s1", "s2"],
      ok: true,
      waits_for_pick: true,
      stale: true
    });
    expect(answer.results?.[0]?.stale_reason).toContain("cleared");
    expect(answer.timeline_synced_shot_ids).toBeUndefined();
    expect(answer.timeline_id).toBeUndefined();

    const doc = await read(board.id);
    expect(doc.shots[0].clip?.asset_id).toBe(initialAssetId);
    expect(doc.shots[0].clip_versions).toHaveLength(2);
    expect(doc.shots[0].clip_versions?.[1]).toMatchObject({
      asset_id: answer.results?.[0]?.asset_id,
      waits_for_pick: true
    });
    expect(doc.shots[1].covered_by).toBeNull();
    expect(doc.shots[1].status).toBe("keyframe_ready");

    const timelineClips = (
      await TimelineSequence.findById(assembled.timeline_id)
    )!.toDocument().clips;
    expect(
      timelineClips
        .filter(
          (clip) =>
            clip.storyboardShotId === "s1" || clip.storyboardShotId === "s2"
        )
        .every((clip) => clip.currentAssetId === initialAssetId)
    ).toBe(true);
  });

  // ── F27: timeline sync verifies current storyboard state per attempt ────

  it("F27: skips group A during timeline sync when group A switches takes before group B finishes rendering", async () => {
    const board = await makeBoard([
      shot("s1", 0, { scene_id: "scene-a" }),
      shot("s2", 1, { scene_id: "scene-a" }),
      shot("s3", 2, { scene_id: "scene-b" }),
      shot("s4", 3, { scene_id: "scene-b" })
    ]);
    const context = ctx();
    await render(context, { storyboard_id: board.id });
    const assembled = await assemble(context, board.id);

    const switchGroupAToNewerTake = async (assetId: string): Promise<void> => {
      await mutateBoard(board.id, (doc) => {
        const s1 = doc.shots[0];
        const newerClip = {
          type: "video" as const,
          asset_id: assetId,
          uri: `asset://${assetId}`,
          covers: s1.clip?.covers
        };
        doc.shots[0] = {
          ...s1,
          clip: newerClip,
          clip_versions: [...(s1.clip_versions ?? []), newerClip]
        };
      });
      const seq = await TimelineSequence.findById(assembled.timeline_id);
      const seqDoc = seq!.toDocument();
      const updatedClips = seqDoc.clips.map((clip) =>
        clip.storyboardShotId === "s1" || clip.storyboardShotId === "s2"
          ? { ...clip, currentAssetId: assetId }
          : clip
      );
      const saved = await TimelineSequence.updateDocumentIfUnchanged(
        seq!.id,
        seq!.updated_at,
        { ...seqDoc, clips: updatedClips }
      );
      expect(saved).toBeTruthy();
    };

    // With concurrency: 1, group A finishes and lands first. While group B is
    // rendering, the user switches group A to a newer take on the board + timeline.
    let batchCalls = 0;
    context.runProviderPrediction.mockImplementation(async () => {
      batchCalls += 1;
      if (batchCalls === 2) {
        await switchGroupAToNewerTake("take-a2");
      }
      return MP4;
    });

    const answer = await render(context, {
      storyboard_id: board.id,
      targets: ["s1", "s2", "s3", "s4"],
      concurrency: 1
    });

    expect(answer.rendered).toBe(2);
    const groupBAssetId = answer.results?.[1]?.asset_id;
    expect(groupBAssetId).toBeTruthy();
    expect(answer.timeline_id).toBe(assembled.timeline_id);
    expect(answer.timeline_synced_shot_ids).toEqual(["s3", "s4"]);
    expect(answer.timeline_reassembly_needed).toBeUndefined();

    const afterClips = (
      await TimelineSequence.findById(assembled.timeline_id)
    )!.toDocument().clips;
    const groupAClips = afterClips.filter(
      (clip) => clip.storyboardShotId === "s1" || clip.storyboardShotId === "s2"
    );
    const groupBClips = afterClips.filter(
      (clip) => clip.storyboardShotId === "s3" || clip.storyboardShotId === "s4"
    );
    expect(groupAClips.length).toBeGreaterThan(0);
    expect(groupBClips.length).toBeGreaterThan(0);
    expect(groupAClips.every((clip) => clip.currentAssetId === "take-a2")).toBe(
      true
    );
    expect(
      groupBClips.every((clip) => clip.currentAssetId === groupBAssetId)
    ).toBe(true);
  });

  it("F27: skips timeline write completely when all outcomes are superseded before sync", async () => {
    const board = await makeBoard([shot("s1", 0), shot("s2", 1)]);
    const context = ctx();
    await render(context, { storyboard_id: board.id });
    const assembled = await assemble(context, board.id);

    const origBoardUpdate = Storyboard.updateFieldsIfUnchanged.bind(Storyboard);
    const origTimelineUpdate =
      TimelineSequence.updateDocumentIfUnchanged.bind(TimelineSequence);
    let boardSuperseded = false;
    let syncTimelineWrites = 0;

    const boardSpy = vi
      .spyOn(Storyboard, "updateFieldsIfUnchanged")
      .mockImplementation(async (id, expected, fields, meta) => {
        const saved = await origBoardUpdate(id, expected, fields, meta);
        const isLandingWrite = Boolean(
          meta?.ops?.some((op) => op.tool === "set_board")
        );
        if (saved && isLandingWrite && !boardSuperseded) {
          boardSuperseded = true;
          boardSpy.mockImplementation(origBoardUpdate);
          await mutateBoard(board.id, (doc) => {
            const s1 = doc.shots[0];
            const newerClip = {
              type: "video" as const,
              asset_id: "take-newer",
              uri: "asset://take-newer",
              covers: s1.clip?.covers
            };
            doc.shots[0] = {
              ...s1,
              clip: newerClip,
              clip_versions: [...(s1.clip_versions ?? []), newerClip]
            };
          });
          const seq = await TimelineSequence.findById(assembled.timeline_id);
          const seqDoc = seq!.toDocument();
          const savedSeq = await origTimelineUpdate(seq!.id, seq!.updated_at, {
            ...seqDoc,
            clips: seqDoc.clips.map((clip) =>
              clip.storyboardShotId === "s1" || clip.storyboardShotId === "s2"
                ? { ...clip, currentAssetId: "take-newer" }
                : clip
            )
          });
          expect(savedSeq).toBeTruthy();
        }
        return saved;
      });

    const timelineSpy = vi
      .spyOn(TimelineSequence, "updateDocumentIfUnchanged")
      .mockImplementation(async (id, expected, doc) => {
        syncTimelineWrites += 1;
        return origTimelineUpdate(id, expected, doc);
      });

    try {
      const answer = await render(context, {
        storyboard_id: board.id,
        targets: ["s1", "s2"]
      });

      expect(answer.rendered).toBe(1);
      expect(answer.timeline_id).toBeUndefined();
      expect(answer.timeline_synced_shot_ids).toBeUndefined();
      expect(answer.timeline_reassembly_needed).toBeUndefined();
      expect(syncTimelineWrites).toBe(0);

      const afterClips = (
        await TimelineSequence.findById(assembled.timeline_id)
      )!.toDocument().clips;
      expect(
        afterClips
          .filter(
            (clip) =>
              clip.storyboardShotId === "s1" || clip.storyboardShotId === "s2"
          )
          .every((clip) => clip.currentAssetId === "take-newer")
      ).toBe(true);
    } finally {
      boardSpy.mockRestore();
      timelineSpy.mockRestore();
    }
  });

  it("F27: re-reads storyboard on timeline CAS retry and skips a group superseded between attempts", async () => {
    const board = await makeBoard([
      shot("s1", 0, { scene_id: "scene-a" }),
      shot("s2", 1, { scene_id: "scene-a" }),
      shot("s3", 2, { scene_id: "scene-b" }),
      shot("s4", 3, { scene_id: "scene-b" })
    ]);
    const context = ctx();
    await render(context, { storyboard_id: board.id });
    const assembled = await assemble(context, board.id);

    const origTimelineUpdate =
      TimelineSequence.updateDocumentIfUnchanged.bind(TimelineSequence);
    let injectedConflict = false;
    const timelineSpy = vi
      .spyOn(TimelineSequence, "updateDocumentIfUnchanged")
      .mockImplementation(async (id, expected, doc) => {
        if (!injectedConflict) {
          injectedConflict = true;
          await mutateBoard(board.id, (boardDoc) => {
            const s1 = boardDoc.shots[0];
            const newerClip = {
              type: "video" as const,
              asset_id: "take-a2-retry",
              uri: "asset://take-a2-retry",
              covers: s1.clip?.covers
            };
            boardDoc.shots[0] = {
              ...s1,
              clip: newerClip,
              clip_versions: [...(s1.clip_versions ?? []), newerClip]
            };
          });
          const seq = await TimelineSequence.findById(assembled.timeline_id);
          const seqDoc = seq!.toDocument();
          const savedSeq = await origTimelineUpdate(seq!.id, seq!.updated_at, {
            ...seqDoc,
            clips: seqDoc.clips.map((clip) =>
              clip.storyboardShotId === "s1" || clip.storyboardShotId === "s2"
                ? { ...clip, currentAssetId: "take-a2-retry" }
                : clip
            )
          });
          expect(savedSeq).toBeTruthy();
        }
        return origTimelineUpdate(id, expected, doc);
      });

    try {
      const answer = await render(context, {
        storyboard_id: board.id,
        targets: ["s1", "s2", "s3", "s4"],
        concurrency: 1
      });

      expect(injectedConflict).toBe(true);
      expect(answer.rendered).toBe(2);
      const groupBAssetId = answer.results?.[1]?.asset_id;
      expect(groupBAssetId).toBeTruthy();
      expect(answer.timeline_id).toBe(assembled.timeline_id);
      expect(answer.timeline_synced_shot_ids).toEqual(["s3", "s4"]);
      expect(answer.timeline_reassembly_needed).toBeUndefined();

      const afterClips = (
        await TimelineSequence.findById(assembled.timeline_id)
      )!.toDocument().clips;
      expect(
        afterClips
          .filter(
            (clip) =>
              clip.storyboardShotId === "s1" || clip.storyboardShotId === "s2"
          )
          .every((clip) => clip.currentAssetId === "take-a2-retry")
      ).toBe(true);
      expect(
        afterClips
          .filter(
            (clip) =>
              clip.storyboardShotId === "s3" || clip.storyboardShotId === "s4"
          )
          .every((clip) => clip.currentAssetId === groupBAssetId)
      ).toBe(true);
    } finally {
      timelineSpy.mockRestore();
    }
  });

  it("F27: skips timeline sync when the storyboard timeline_id changes before sync", async () => {
    const board = await makeBoard([shot("s1", 0), shot("s2", 1)]);
    const context = ctx();
    const initial = await render(context, { storyboard_id: board.id });
    const initialAssetId = initial.results?.[0]?.asset_id;
    const assembled = await assemble(context, board.id);

    const origBoardUpdate = Storyboard.updateFieldsIfUnchanged.bind(Storyboard);
    let unlinked = false;
    const boardSpy = vi
      .spyOn(Storyboard, "updateFieldsIfUnchanged")
      .mockImplementation(async (id, expected, fields, meta) => {
        const saved = await origBoardUpdate(id, expected, fields, meta);
        const isLandingWrite = Boolean(
          meta?.ops?.some((op) => op.tool === "set_board")
        );
        if (saved && isLandingWrite && !unlinked) {
          unlinked = true;
          boardSpy.mockImplementation(origBoardUpdate);
          const unlinkedRow = await origBoardUpdate(
            board.id,
            saved.updated_at,
            { timeline_id: null }
          );
          expect(unlinkedRow).toBeTruthy();
        }
        return saved;
      });

    try {
      const answer = await render(context, {
        storyboard_id: board.id,
        targets: ["s1", "s2"]
      });

      expect(answer.rendered).toBe(1);
      expect(answer.timeline_id).toBeUndefined();
      expect(answer.timeline_synced_shot_ids).toBeUndefined();

      const afterClips = (
        await TimelineSequence.findById(assembled.timeline_id)
      )!.toDocument().clips;
      expect(
        afterClips
          .filter(
            (clip) =>
              clip.storyboardShotId === "s1" || clip.storyboardShotId === "s2"
          )
          .every((clip) => clip.currentAssetId === initialAssetId)
      ).toBe(true);
    } finally {
      boardSpy.mockRestore();
    }
  });

  // ── O-BE-3: direction takes enforce production guards & keep owner ──────

  it.each([
    [
      "still_motion_graphics",
      productionRequirement.parse({ media_strategy: "still_motion_graphics" })
    ],
    [
      "protected_inputs",
      productionRequirement.parse({
        protected_inputs: [
          { id: "logo", kind: "logo", asset_id: "logo-asset" }
        ]
      })
    ]
  ])(
    "O-BE-3: blocks a direction take when a shot has %s production guard",
    async (_label, production) => {
      const board = await makeBoard([shot("s1", 0), shot("s2", 1)]);
      const context = ctx();
      await render(context, { storyboard_id: board.id });
      expect(context.runProviderPrediction).toHaveBeenCalledTimes(1);

      await mutateBoard(board.id, (doc) => {
        doc.shots[1] = { ...doc.shots[1], production };
      });

      const answer = await render(context, {
        storyboard_id: board.id,
        targets: ["s2"],
        direction: "Push in slower."
      });

      expect(answer.rendered).toBe(0);
      expect(answer.blocked).toEqual([
        {
          shot_ids: ["s1", "s2"],
          blockers: [SCENE_CLIP_PROTECTED_ISSUE]
        }
      ]);
      expect(context.runProviderPrediction).toHaveBeenCalledTimes(1);
    }
  );

  it("O-BE-3: refuses a direction take if a follower was reordered in front of the owner", async () => {
    const board = await makeBoard([shot("s1", 0), shot("s2", 1)]);
    const context = ctx();
    await render(context, { storyboard_id: board.id });
    expect(context.runProviderPrediction).toHaveBeenCalledTimes(1);

    await mutateBoard(board.id, (doc) => {
      doc.shots = [
        { ...doc.shots[1], index: 0 },
        { ...doc.shots[0], index: 1 }
      ];
    });

    const answer = await render(context, {
      storyboard_id: board.id,
      targets: ["s1"],
      direction: "Warmer light."
    });

    expect(answer.rendered).toBe(0);
    expect(answer.blocked).toHaveLength(1);
    expect(answer.blocked[0]?.blockers[0]).toMatch(/owner|first|reorder/i);
    expect(context.runProviderPrediction).toHaveBeenCalledTimes(1);
    const doc = await read(board.id);
    const follower = doc.shots.find((s) => s.id === "s2");
    expect(follower?.clip_versions ?? []).toHaveLength(0);
  });

  // ── O-BE-4: pre-spend CAS claim prevents concurrent double-spend ────────

  it("O-BE-4: claims owner with CAS so two concurrent calls make only one paid provider call, and restores status on failure", async () => {
    const board = await makeBoard([shot("s1", 0), shot("s2", 1)]);
    const context = ctx() as ProcessingContext & {
      runProviderPrediction: ReturnType<typeof vi.fn>;
      getProvider: ReturnType<typeof vi.fn>;
    };

    // Hold both concurrent calls in planning until both have read the clean
    // board, so both plan ["s1", "s2"] and race into the pre-spend CAS claim.
    let releasePlanning!: () => void;
    const bothPlanned = new Promise<void>((resolve) => {
      releasePlanning = resolve;
    });
    let planningCalls = 0;
    context.getProvider = vi.fn(async () => ({
      getAvailableVideoModels: async () => {
        planningCalls += 1;
        if (planningCalls === 2) {
          releasePlanning();
        }
        await bothPlanned;
        return [];
      }
    }));

    let releaseProvider!: () => void;
    const providerGate = new Promise<void>((resolve) => {
      releaseProvider = resolve;
    });
    let statusDuringRender: string | undefined;

    context.runProviderPrediction.mockImplementationOnce(async () => {
      statusDuringRender = (await read(board.id)).shots[0]?.status;
      await providerGate;
      return MP4;
    });

    const first = render(context, { storyboard_id: board.id });
    const second = render(context, { storyboard_id: board.id });

    for (let i = 0; i < 30 && !statusDuringRender; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(statusDuringRender).toBe("clip_generating");
    releaseProvider();

    const [resA, resB] = await Promise.all([first, second]);
    expect(context.runProviderPrediction).toHaveBeenCalledTimes(1);
    const winner = resA.rendered === 1 ? resA : resB;
    const loser = resA.rendered === 1 ? resB : resA;
    expect(winner.rendered).toBe(1);
    expect(loser.rendered).toBe(0);
    expect(loser.failed).toBe(0);
    expect(loser.skipped).toEqual([
      { shot_ids: ["s1", "s2"], reason: "rendering" }
    ]);

    // Failure restores status from clip_generating so a retry can proceed.
    const board2 = await makeBoard([shot("s1", 0), shot("s2", 1)]);
    const ctx2 = ctx();
    ctx2.runProviderPrediction.mockRejectedValueOnce(new Error("provider down"));

    const failed = await render(ctx2, { storyboard_id: board2.id });
    expect(failed.rendered).toBe(0);
    expect(failed.failed).toBe(1);
    expect((await read(board2.id)).shots[0]?.status).toBe("keyframe_ready");

    const retried = await render(ctx2, { storyboard_id: board2.id });
    expect(retried.rendered).toBe(1);
    expect(retried.failed).toBe(0);
    expect((await read(board2.id)).shots[0]?.status).toBe("rendered");
  });

  // ── O-BE-5: entity_ids / slug / entity reference recast detection ───────

  it("O-BE-5: marks plan stale and lands inactive when shot entity_ids or entity references change mid-render", async () => {
    const entityA = await Asset.create<Asset>({
      user_id: "u1",
      name: "Mara",
      content_type: "image/png",
      metadata: {
        [ENTITY_METADATA_KEY]: {
          kind: "character",
          name: "Mara",
          descriptor: "runner",
          reference_asset_id: "still-entity-a"
        }
      }
    });
    const entityB = await Asset.create<Asset>({
      user_id: "u1",
      name: "Devon",
      content_type: "image/png",
      metadata: {
        [ENTITY_METADATA_KEY]: {
          kind: "character",
          name: "Devon",
          descriptor: "detective",
          reference_asset_id: "still-entity-b"
        }
      }
    });
    const board = await makeBoard(
      [
        shot("s1", 0, { slug: "Mara enters", entity_ids: [entityA.id] }),
        shot("s2", 1, { slug: "Mara runs", entity_ids: [entityA.id] })
      ],
      {
        entityIds: [entityA.id, entityB.id],
        one_take: { prompt: "", reference_source: "entities" }
      }
    );
    const context = ctx();
    context.runProviderPrediction.mockImplementationOnce(async () => {
      await mutateBoard(board.id, (doc) => {
        doc.shots[0] = { ...doc.shots[0], entity_ids: [entityB.id] };
      });
      return MP4;
    });

    const answer = await render(context, { storyboard_id: board.id });

    expect(answer.rendered).toBe(1);
    expect(answer.results?.[0]).toMatchObject({
      ok: true,
      waits_for_pick: true,
      stale: true
    });
    const doc = await read(board.id);
    expect(doc.shots[0].clip).toBeUndefined();
    expect(doc.shots[0].status).toBe("keyframe_ready");
    expect(doc.shots[0].clip_versions).toHaveLength(1);
    expect(doc.shots[0].clip_versions?.[0]?.waits_for_pick).toBe(true);
    expect(doc.shots[1].covered_by).toBeUndefined();

    // Swapping an entity's reference image mid-render also marks the plan stale.
    const board2 = await makeBoard(
      [
        shot("s1", 0, { entity_ids: [entityA.id] }),
        shot("s2", 1, { entity_ids: [entityA.id] })
      ],
      {
        entityIds: [entityA.id],
        one_take: { prompt: "", reference_source: "entities" }
      }
    );
    const ctx2 = ctx();
    ctx2.runProviderPrediction.mockImplementationOnce(async () => {
      const fresh = await Asset.find("u1", entityA.id);
      fresh!.metadata = {
        [ENTITY_METADATA_KEY]: {
          kind: "character",
          name: "Mara",
          descriptor: "runner",
          reference_asset_id: "still-entity-a-v2"
        }
      };
      await fresh!.save();
      return MP4;
    });

    const answer2 = await render(ctx2, { storyboard_id: board2.id });
    expect(answer2.rendered).toBe(1);
    expect(answer2.results?.[0]).toMatchObject({
      ok: true,
      waits_for_pick: true,
      stale: true
    });
    expect(answer2.results?.[0]?.stale_reason).toMatch(/reference/i);
    const doc2 = await read(board2.id);
    expect(doc2.shots[0].clip).toBeUndefined();
    expect(doc2.shots[0].clip_versions?.[0]?.waits_for_pick).toBe(true);
  });

  // ── O-BE-10: exhausted timeline CAS writes surface reassembly needed ────

  it("O-BE-10: reports timeline_reassembly_needed when every timeline CAS write attempt fails", async () => {
    const board = await makeBoard([shot("s1", 0), shot("s2", 1)]);
    const context = ctx();
    await render(context, { storyboard_id: board.id });
    const assembled = await assemble(context, board.id);

    const timelineSpy = vi
      .spyOn(TimelineSequence, "updateDocumentIfUnchanged")
      .mockResolvedValue(null);

    try {
      const answer = await render(context, {
        storyboard_id: board.id,
        targets: ["s1", "s2"]
      });

      expect(answer.rendered).toBe(1);
      expect(answer.timeline_id).toBe(assembled.timeline_id);
      expect(answer.timeline_synced_shot_ids).toBeUndefined();
      expect(answer.timeline_reassembly_needed).toBe(true);
      expect(answer.timeline_reassembly_shot_ids).toEqual(
        expect.arrayContaining(["s1", "s2"])
      );
    } finally {
      timelineSpy.mockRestore();
    }
  });

  // ── O-BE-16 & O-BE-20: full-group claims, overlap protection, ownership ─

  it("O-BE-16: claims all shots of a 3-shot scene so a concurrent default call skips [s1,s2,s3] with 0 spend and empty single_shot_ids", async () => {
    const board = await makeBoard([
      shot("s1", 0),
      shot("s2", 1),
      shot("s3", 2)
    ]);
    const context = ctx();
    let releaseCall1!: () => void;
    const call1Gate = new Promise<void>((resolve) => {
      releaseCall1 = resolve;
    });
    let call1EnteredProvider!: () => void;
    const call1Started = new Promise<void>((resolve) => {
      call1EnteredProvider = resolve;
    });
    let statusesDuringCall1: string[] = [];

    context.runProviderPrediction.mockImplementationOnce(async () => {
      statusesDuringCall1 = (await read(board.id)).shots.map((s) => s.status);
      call1EnteredProvider();
      await call1Gate;
      return MP4;
    });

    const call1 = render(context, { storyboard_id: board.id });
    await call1Started;

    // All 3 shots in the group must be marked clip_generating while Call 1 runs.
    expect(statusesDuringCall1).toEqual([
      "clip_generating",
      "clip_generating",
      "clip_generating"
    ]);

    // Call 2 starts after Call 1 has committed its claim to the board.
    const call2 = await render(context, { storyboard_id: board.id });
    expect(context.runProviderPrediction).toHaveBeenCalledTimes(1);
    expect(call2.rendered).toBe(0);
    expect(call2.failed).toBe(0);
    expect(call2.skipped).toEqual([
      { shot_ids: ["s1", "s2", "s3"], reason: "rendering" }
    ]);
    expect(call2.single_shot_ids).toEqual([]);

    releaseCall1();
    const res1 = await call1;
    expect(res1.rendered).toBe(1);
    expect(res1.failed).toBe(0);
    expect((await read(board.id)).shots.map((s) => s.status)).toEqual([
      "rendered",
      "rendered",
      "rendered"
    ]);
  });

  it("O-BE-16: skips overlapping explicit targets [s1,s2] and [s2,s3] without double-spending", async () => {
    // Case 1: Call 2 starts while Call 1 holds the committed claim on [s1, s2].
    const board = await makeBoard([
      shot("s1", 0),
      shot("s2", 1),
      shot("s3", 2)
    ]);
    const context = ctx();
    let releaseCall1!: () => void;
    const call1Gate = new Promise<void>((resolve) => {
      releaseCall1 = resolve;
    });
    let call1EnteredProvider!: () => void;
    const call1Started = new Promise<void>((resolve) => {
      call1EnteredProvider = resolve;
    });

    context.runProviderPrediction.mockImplementationOnce(async () => {
      call1EnteredProvider();
      await call1Gate;
      return MP4;
    });

    const call1 = render(context, {
      storyboard_id: board.id,
      targets: ["s1", "s2"]
    });
    await call1Started;

    const call2 = await render(context, {
      storyboard_id: board.id,
      targets: ["s2", "s3"]
    });
    expect(context.runProviderPrediction).toHaveBeenCalledTimes(1);
    expect(call2.rendered).toBe(0);
    expect(call2.failed).toBe(0);
    expect(call2.skipped).toEqual([
      { shot_ids: ["s2", "s3"], reason: "rendering" }
    ]);
    expect(call2.single_shot_ids).toEqual([]);

    releaseCall1();
    const res1 = await call1;
    expect(res1.rendered).toBe(1);

    // Case 2: Both overlapping calls plan before either commits and race into claimSceneClip.
    const board2 = await makeBoard([
      shot("s1", 0),
      shot("s2", 1),
      shot("s3", 2)
    ]);
    const ctx2 = ctx() as ProcessingContext & {
      runProviderPrediction: ReturnType<typeof vi.fn>;
      getProvider: ReturnType<typeof vi.fn>;
    };
    let releasePlanning!: () => void;
    const bothPlanned = new Promise<void>((resolve) => {
      releasePlanning = resolve;
    });
    let planningCalls = 0;
    ctx2.getProvider = vi.fn(async () => ({
      getAvailableVideoModels: async () => {
        planningCalls += 1;
        if (planningCalls === 2) {
          releasePlanning();
        }
        await bothPlanned;
        return [];
      }
    }));

    const [raceA, raceB] = await Promise.all([
      render(ctx2, { storyboard_id: board2.id, targets: ["s1", "s2"] }),
      render(ctx2, { storyboard_id: board2.id, targets: ["s2", "s3"] })
    ]);
    expect(ctx2.runProviderPrediction).toHaveBeenCalledTimes(1);
    const winner = raceA.rendered === 1 ? raceA : raceB;
    const loser = raceA.rendered === 1 ? raceB : raceA;
    expect(winner.rendered).toBe(1);
    expect(loser.rendered).toBe(0);
    expect(loser.failed).toBe(0);
    expect(loser.skipped).toHaveLength(1);
    expect(loser.skipped[0]?.reason).toBe("rendering");
    expect(loser.single_shot_ids).toEqual([]);
  });

  it("O-BE-16 & O-BE-20: restores all 3 shots' previous statuses on failure, and a delayed release never clears a newer claim after cancellation", async () => {
    // Part 1: Failure restores every shot's previous status so a retry succeeds.
    const board = await makeBoard([
      shot("s1", 0, { status: "keyframe_ready" }),
      shot("s2", 1, { status: "failed" }),
      shot("s3", 2, { keyframe: null, status: "planned" })
    ]);
    const context = ctx();
    context.runProviderPrediction.mockRejectedValueOnce(
      new Error("provider outage")
    );

    const failed = await render(context, { storyboard_id: board.id });
    expect(failed.rendered).toBe(0);
    expect(failed.failed).toBe(1);
    expect((await read(board.id)).shots.map((s) => s.status)).toEqual([
      "keyframe_ready",
      "failed",
      "planned"
    ]);

    const retried = await render(context, { storyboard_id: board.id });
    expect(retried.rendered).toBe(1);
    expect(retried.failed).toBe(0);
    expect((await read(board.id)).shots.map((s) => s.status)).toEqual([
      "rendered",
      "rendered",
      "rendered"
    ]);

    // Part 2: Editor cancels Call 1 -> Call 2 starts and owns [s1, s2, s3] ->
    // Call 1's delayed failure/release must NOT clear Call 2's clip_generating claim.
    const board2 = await makeBoard([
      shot("s1", 0),
      shot("s2", 1),
      shot("s3", 2)
    ]);
    const ctx2 = ctx();
    let rejectCall1!: (error: Error) => void;
    const call1Gate = new Promise<Uint8Array>((_resolve, reject) => {
      rejectCall1 = reject;
    });
    let call1StartedResolve!: () => void;
    const call1Started = new Promise<void>((resolve) => {
      call1StartedResolve = resolve;
    });
    let resolveCall2!: (bytes: Uint8Array) => void;
    const call2Gate = new Promise<Uint8Array>((resolve) => {
      resolveCall2 = resolve;
    });
    let call2StartedResolve!: () => void;
    const call2Started = new Promise<void>((resolve) => {
      call2StartedResolve = resolve;
    });

    ctx2.runProviderPrediction
      .mockImplementationOnce(async () => {
        call1StartedResolve();
        return call1Gate;
      })
      .mockImplementationOnce(async () => {
        call2StartedResolve();
        return call2Gate;
      });

    const call1Promise = render(ctx2, { storyboard_id: board2.id });
    await call1Started;
    expect((await read(board2.id)).shots.map((s) => s.status)).toEqual([
      "clip_generating",
      "clip_generating",
      "clip_generating"
    ]);

    // Editor cancels Call 1 on the board while Call 1's provider call is still hanging.
    await mutateBoard(board2.id, (doc) => {
      doc.shots = doc.shots.map((s) => ({ ...s, status: "keyframe_ready" }));
    });

    // Call 2 takes over the board cleanly.
    const call2Promise = render(ctx2, { storyboard_id: board2.id });
    await call2Started;
    expect((await read(board2.id)).shots.map((s) => s.status)).toEqual([
      "clip_generating",
      "clip_generating",
      "clip_generating"
    ]);

    // Delayed failure + release of Call 1 must leave Call 2's claim intact.
    rejectCall1(new Error("aborted after editor cancel"));
    const call1Result = await call1Promise;
    expect(call1Result.failed).toBe(1);
    expect((await read(board2.id)).shots.map((s) => s.status)).toEqual([
      "clip_generating",
      "clip_generating",
      "clip_generating"
    ]);

    // A third call arriving now must still see Call 2's active claim and skip without paying.
    const call3Result = await render(ctx2, { storyboard_id: board2.id });
    expect(call3Result.rendered).toBe(0);
    expect(call3Result.skipped).toEqual([
      { shot_ids: ["s1", "s2", "s3"], reason: "rendering" }
    ]);
    expect(call3Result.single_shot_ids).toEqual([]);
    expect(ctx2.runProviderPrediction).toHaveBeenCalledTimes(2);

    // Call 2 completes and lands normally.
    resolveCall2(MP4);
    const call2Result = await call2Promise;
    expect(call2Result.rendered).toBe(1);
    expect(call2Result.failed).toBe(0);
    expect((await read(board2.id)).shots.map((s) => s.status)).toEqual([
      "rendered",
      "rendered",
      "rendered"
    ]);
  });

  it("O-BE-20: reports fresh persisted generating targets as skipped and recovers stale dead-process claims past TTL", async () => {
    const board = await makeBoard([
      shot("s1", 0, { status: "clip_generating" }),
      shot("s2", 1, { status: "clip_generating" }),
      shot("s3", 2, { status: "clip_generating" })
    ]);
    const context = ctx();

    // Fresh persisted clip_generating (not in activeSceneClipClaims) skips cleanly.
    const explicitPair = await render(context, {
      storyboard_id: board.id,
      targets: ["s1", "s2"]
    });
    expect(explicitPair.rendered).toBe(0);
    expect(explicitPair.skipped).toEqual([
      { shot_ids: ["s1", "s2"], reason: "rendering" }
    ]);
    expect(explicitPair.single_shot_ids).toEqual([]);

    const explicitSingle = await render(context, {
      storyboard_id: board.id,
      targets: ["s1"]
    });
    expect(explicitSingle.rendered).toBe(0);
    expect(explicitSingle.skipped).toEqual([
      { shot_ids: ["s1"], reason: "rendering" }
    ]);
    expect(explicitSingle.single_shot_ids).toEqual([]);
    expect(context.runProviderPrediction).not.toHaveBeenCalled();

    // Past the 15-minute stale-claim TTL with no in-process owner, recovery proceeds.
    const nowSpy = vi
      .spyOn(Date, "now")
      .mockReturnValue(Date.now() + 16 * 60 * 1000);
    try {
      const recovered = await render(context, { storyboard_id: board.id });
      expect(recovered.rendered).toBe(1);
      expect(recovered.failed).toBe(0);
      expect(recovered.skipped).toEqual([]);
      expect(context.runProviderPrediction).toHaveBeenCalledTimes(1);
      expect((await read(board.id)).shots.map((s) => s.status)).toEqual([
        "rendered",
        "rendered",
        "rendered"
      ]);
    } finally {
      nowSpy.mockRestore();
    }
  });

  // ── F37: durable renewable leases across independent workers ───────────

  it("F37: renews durable lease across >15m generations so an independent worker skips, and fences superseded late landing/release", async () => {
    vi.useFakeTimers();
    try {
      const startTime = Date.parse("2026-06-01T12:00:00.000Z");
      vi.setSystemTime(startTime);

      // Part 1: Worker A holds a long generation exceeding both lease TTL and
      // 15 minutes; lease renewal keeps lease_until ahead of now so Worker B
      // sees the durable lease and skips without paying.
      const board = await makeBoard([shot("s1", 0), shot("s2", 1)]);
      const ctxA = ctx();
      const ctxB = ctx();
      let resolveWorkerA!: (bytes: Uint8Array) => void;
      const workerAGate = new Promise<Uint8Array>((resolve) => {
        resolveWorkerA = resolve;
      });
      let workerAEnteredResolve!: () => void;
      const workerAEntered = new Promise<void>((resolve) => {
        workerAEnteredResolve = resolve;
      });
      ctxA.runProviderPrediction.mockImplementationOnce(async () => {
        workerAEnteredResolve();
        return workerAGate;
      });

      const workerAPromise = render(ctxA, { storyboard_id: board.id });
      await workerAEntered;

      const initialDoc = await read(board.id);
      expect(initialDoc.scene_clip_claims).toHaveLength(1);
      const initialClaim = initialDoc.scene_clip_claims![0];
      expect(initialClaim).toMatchObject({
        owner_shot_id: "s1",
        shot_ids: ["s1", "s2"]
      });
      expect(initialClaim.lease_until).toBe(
        initialClaim.claimed_at + SCENE_CLIP_LEASE_TTL_MS
      );

      // Advance past 16 minutes in renewal steps (> lease TTL and > 15m TTL).
      const totalAdvanceMs = 16 * 60 * 1000;
      const steps = Math.ceil(
        totalAdvanceMs / SCENE_CLIP_LEASE_RENEW_INTERVAL_MS
      );
      for (let i = 0; i < steps; i++) {
        await vi.advanceTimersByTimeAsync(SCENE_CLIP_LEASE_RENEW_INTERVAL_MS);
      }

      const renewedDoc = await read(board.id);
      expect(renewedDoc.scene_clip_claims).toHaveLength(1);
      const renewedClaim = renewedDoc.scene_clip_claims![0];
      expect(renewedClaim.claim_id).toBe(initialClaim.claim_id);
      expect(renewedClaim.claimed_at).toBe(initialClaim.claimed_at);
      expect(renewedClaim.lease_until).toBeGreaterThan(Date.now());
      expect(renewedClaim.lease_until).toBeGreaterThan(
        initialClaim.lease_until
      );

      // Independent Worker B checks dry_run and live render — both skip cleanly.
      const dryB = await render(ctxB, {
        storyboard_id: board.id,
        dry_run: true
      });
      expect(dryB.scene_clips).toEqual([]);
      expect(dryB.skipped).toEqual([
        { shot_ids: ["s1", "s2"], reason: "rendering" }
      ]);

      const resB = await render(ctxB, { storyboard_id: board.id });
      expect(resB.rendered).toBe(0);
      expect(resB.failed).toBe(0);
      expect(resB.skipped).toEqual([
        { shot_ids: ["s1", "s2"], reason: "rendering" }
      ]);
      expect(resB.single_shot_ids).toEqual([]);
      expect(ctxB.runProviderPrediction).not.toHaveBeenCalled();

      // Worker A finishes and clears its durable claim atomically.
      resolveWorkerA(MP4);
      const resA = await workerAPromise;
      expect(resA.rendered).toBe(1);
      expect(resA.failed).toBe(0);
      const finishedDoc = await read(board.id);
      expect(finishedDoc.scene_clip_claims).toBeUndefined();
      expect(finishedDoc.shots.map((s) => s.status)).toEqual([
        "rendered",
        "rendered"
      ]);

      // Part 2: Worker A's claim expires and Worker B replaces its claim_id ->
      // Worker A's late landing lands ONLY as inactive waits_for_pick without
      // disturbing Worker B's claim, and Worker B lands actively afterwards.
      const board2 = await makeBoard([shot("s1", 0), shot("s2", 1)]);
      const ctxA2 = ctx();
      const ctxB2 = ctx();
      let resolveA2!: (bytes: Uint8Array) => void;
      const gateA2 = new Promise<Uint8Array>((resolve) => {
        resolveA2 = resolve;
      });
      let enteredA2Resolve!: () => void;
      const enteredA2 = new Promise<void>((resolve) => {
        enteredA2Resolve = resolve;
      });
      ctxA2.runProviderPrediction.mockImplementationOnce(async () => {
        enteredA2Resolve();
        return gateA2;
      });

      const runA2 = render(ctxA2, { storyboard_id: board2.id });
      await enteredA2;
      const claimA2 = (await read(board2.id)).scene_clip_claims?.[0];
      expect(claimA2).toBeDefined();

      // Simulate Worker A's lease expiring (e.g. network partition / pause).
      await mutateBoard(board2.id, (doc) => {
        doc.scene_clip_claims = (doc.scene_clip_claims ?? []).map((entry) => ({
          ...entry,
          lease_until: Date.now() - 1000
        }));
      });

      let resolveB2!: (bytes: Uint8Array) => void;
      const gateB2 = new Promise<Uint8Array>((resolve) => {
        resolveB2 = resolve;
      });
      let enteredB2Resolve!: () => void;
      const enteredB2 = new Promise<void>((resolve) => {
        enteredB2Resolve = resolve;
      });
      ctxB2.runProviderPrediction.mockImplementationOnce(async () => {
        enteredB2Resolve();
        return gateB2;
      });

      const runB2 = render(ctxB2, { storyboard_id: board2.id });
      await enteredB2;
      const claimsAfterTakeover = (await read(board2.id)).scene_clip_claims;
      expect(claimsAfterTakeover).toHaveLength(1);
      const claimB2 = claimsAfterTakeover![0];
      expect(claimB2.claim_id).not.toBe(claimA2!.claim_id);

      // Advance one renewal interval: Worker A stops renewing without clobbering
      // Worker B, while Worker B extends its own lease.
      // Local SQLite `withTransaction()` yields to real `setImmediate`, so drain
      // real turns after advancing the fake interval timer.
      await vi.advanceTimersByTimeAsync(SCENE_CLIP_LEASE_RENEW_INTERVAL_MS);
      for (let turn = 0; turn < 20; turn++) {
        const claims = (await read(board2.id)).scene_clip_claims;
        if (
          claims?.length === 1 &&
          claims[0].claim_id === claimB2.claim_id &&
          claims[0].lease_until > claimB2.lease_until
        ) {
          break;
        }
        await flushRealEventLoopTurn();
      }
      const afterTickClaims = (await read(board2.id)).scene_clip_claims;
      expect(afterTickClaims).toHaveLength(1);
      expect(afterTickClaims![0].claim_id).toBe(claimB2.claim_id);
      expect(afterTickClaims![0].lease_until).toBeGreaterThan(
        claimB2.lease_until
      );

      // Worker A's late video lands ONLY as an inactive candidate.
      resolveA2(MP4);
      const resA2 = await runA2;
      expect(resA2.rendered).toBe(1);
      expect(resA2.results?.[0]).toMatchObject({
        shot_ids: ["s1", "s2"],
        ok: true,
        waits_for_pick: true,
        stale: true
      });
      expect(resA2.results?.[0]?.stale_reason).toMatch(/superseded/i);

      const midDoc2 = await read(board2.id);
      expect(midDoc2.scene_clip_claims).toHaveLength(1);
      expect(midDoc2.scene_clip_claims![0].claim_id).toBe(claimB2.claim_id);
      expect(midDoc2.shots.map((s) => s.status)).toEqual([
        "clip_generating",
        "clip_generating"
      ]);
      expect(midDoc2.shots[0].clip).toBeUndefined();
      expect(midDoc2.shots[0].clip_versions).toHaveLength(1);
      expect(midDoc2.shots[0].clip_versions?.[0]).toMatchObject({
        asset_id: resA2.results?.[0]?.asset_id,
        waits_for_pick: true
      });

      // Worker B completes and lands actively, keeping both versions.
      resolveB2(MP4);
      const resB2 = await runB2;
      expect(resB2.rendered).toBe(1);
      expect(resB2.results?.[0]?.stale).toBeUndefined();
      expect(resB2.results?.[0]?.waits_for_pick).toBeUndefined();
      const finalDoc2 = await read(board2.id);
      expect(finalDoc2.scene_clip_claims).toBeUndefined();
      expect(finalDoc2.shots.map((s) => s.status)).toEqual([
        "rendered",
        "rendered"
      ]);
      expect(finalDoc2.shots[0].clip?.asset_id).toBe(
        resB2.results?.[0]?.asset_id
      );
      expect(finalDoc2.shots[0].clip_versions).toHaveLength(2);

      // Part 3: Worker A's claim expires, Worker B takes over, and Worker A's
      // late failure/release is a no-op that leaves Worker B's claim intact.
      const board3 = await makeBoard([shot("s1", 0), shot("s2", 1)]);
      const ctxA3 = ctx();
      const ctxB3 = ctx();
      let rejectA3!: (err: Error) => void;
      const gateA3 = new Promise<Uint8Array>((_resolve, reject) => {
        rejectA3 = reject;
      });
      let enteredA3Resolve!: () => void;
      const enteredA3 = new Promise<void>((resolve) => {
        enteredA3Resolve = resolve;
      });
      ctxA3.runProviderPrediction.mockImplementationOnce(async () => {
        enteredA3Resolve();
        return gateA3;
      });

      const runA3 = render(ctxA3, { storyboard_id: board3.id });
      await enteredA3;

      await mutateBoard(board3.id, (doc) => {
        doc.scene_clip_claims = (doc.scene_clip_claims ?? []).map((entry) => ({
          ...entry,
          lease_until: Date.now() - 1000
        }));
      });

      let resolveB3!: (bytes: Uint8Array) => void;
      const gateB3 = new Promise<Uint8Array>((resolve) => {
        resolveB3 = resolve;
      });
      let enteredB3Resolve!: () => void;
      const enteredB3 = new Promise<void>((resolve) => {
        enteredB3Resolve = resolve;
      });
      ctxB3.runProviderPrediction.mockImplementationOnce(async () => {
        enteredB3Resolve();
        return gateB3;
      });

      const runB3 = render(ctxB3, { storyboard_id: board3.id });
      await enteredB3;
      const claimB3 = (await read(board3.id)).scene_clip_claims![0];

      rejectA3(new Error("worker A timed out"));
      const resA3 = await runA3;
      expect(resA3.failed).toBe(1);
      const midDoc3 = await read(board3.id);
      expect(midDoc3.scene_clip_claims).toHaveLength(1);
      expect(midDoc3.scene_clip_claims![0].claim_id).toBe(claimB3.claim_id);
      expect(midDoc3.shots.map((s) => s.status)).toEqual([
        "clip_generating",
        "clip_generating"
      ]);

      resolveB3(MP4);
      const resB3 = await runB3;
      expect(resB3.rendered).toBe(1);
      expect(resB3.failed).toBe(0);
      const finalDoc3 = await read(board3.id);
      expect(finalDoc3.scene_clip_claims).toBeUndefined();
      expect(finalDoc3.shots.map((s) => s.status)).toEqual([
        "rendered",
        "rendered"
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  // ── N1: independent per-group expired lease recovery ───────────────────

  it.each([3, 1])(
    "N1: recovers all 3 crashed groups with expired leases in one call at concurrency=%i even with fresh row.updated_at",
    async (concurrency) => {
      const now = Date.now();
      const expiredClaimedAt = now - 20 * 60 * 1000;
      const expiredLeaseUntil = now - 10 * 60 * 1000;
      const expiredClaims: SceneClipClaim[] = [
        {
          claim_id: "crashed-1",
          owner_shot_id: "s1",
          shot_ids: ["s1", "s2"],
          claimed_at: expiredClaimedAt,
          lease_until: expiredLeaseUntil
        },
        {
          claim_id: "crashed-2",
          owner_shot_id: "s3",
          shot_ids: ["s3", "s4"],
          claimed_at: expiredClaimedAt,
          lease_until: expiredLeaseUntil
        },
        {
          claim_id: "crashed-3",
          owner_shot_id: "s5",
          shot_ids: ["s5", "s6"],
          claimed_at: expiredClaimedAt,
          lease_until: expiredLeaseUntil
        }
      ];

      const board = await makeBoard(
        [
          shot("s1", 0, { scene_id: "sc-1", status: "clip_generating" }),
          shot("s2", 1, { scene_id: "sc-1", status: "clip_generating" }),
          shot("s3", 2, { scene_id: "sc-2", status: "clip_generating" }),
          shot("s4", 3, { scene_id: "sc-2", status: "clip_generating" }),
          shot("s5", 4, { scene_id: "sc-3", status: "clip_generating" }),
          shot("s6", 5, { scene_id: "sc-3", status: "clip_generating" })
        ],
        { scene_clip_claims: expiredClaims }
      );

      // Simulate an editor autosave updating row.updated_at right now; expired
      // per-group leases must stay expired without any Date.now mocking.
      await mutateBoard(board.id, (doc) => {
        doc.brief = "editor autosaved right before recovery";
      });

      const context = ctx();
      const answer = await render(context, {
        storyboard_id: board.id,
        concurrency
      });

      expect(answer.rendered).toBe(3);
      expect(answer.failed).toBe(0);
      expect(answer.skipped).toEqual([]);
      expect(answer.single_shot_ids).toEqual([]);
      expect(context.runProviderPrediction).toHaveBeenCalledTimes(3);

      const finalDoc = await read(board.id);
      expect(finalDoc.scene_clip_claims).toBeUndefined();
      expect(finalDoc.shots.map((s) => s.status)).toEqual([
        "rendered",
        "rendered",
        "rendered",
        "rendered",
        "rendered",
        "rendered"
      ]);
      expect(finalDoc.shots[0].clip?.asset_id).toBeTruthy();
      expect(finalDoc.shots[1].covered_by?.shot_id).toBe("s1");
      expect(finalDoc.shots[2].clip?.asset_id).toBeTruthy();
      expect(finalDoc.shots[3].covered_by?.shot_id).toBe("s3");
      expect(finalDoc.shots[4].clip?.asset_id).toBeTruthy();
      expect(finalDoc.shots[5].covered_by?.shot_id).toBe("s5");
    }
  );

  // ── F38: editor autosave preserves server-owned scene_clip_claims ──────

  it("F38: preserves scene_clip_claims across editor-shaped save so renewal and active landing succeed, and clears claims on delete or clip replace", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(Date.parse("2026-06-01T14:00:00.000Z"));

      const editorPayloadFromRow = (
        row: Storyboard,
        shotsOverride?: Shot[]
      ): StoryboardDocumentSchema => {
        const doc = row.toDocument() as unknown as {
          shots: Shot[];
          brief: string;
          style: string;
          entityIds: string[];
          aspectRatio: string;
          setupStage: StoryboardDocumentSchema["setupStage"];
          genre: string;
          directorModel: StoryboardDocumentSchema["directorModel"];
          imageModel: StoryboardDocumentSchema["imageModel"];
          videoModel: StoryboardDocumentSchema["videoModel"];
          one_take?: StoryboardDocumentSchema["one_take"];
        };
        // Mirror `StoryboardStore.loadBoard` + `boardToDocument`: omit
        // `scene_clip_claims` and normalize `clip_generating` to
        // `keyframe_ready`.
        const shots = (shotsOverride ?? doc.shots).map((entry) =>
          entry.status === "clip_generating"
            ? { ...entry, status: "keyframe_ready" as const }
            : entry
        );
        return {
          screenplay: null,
          shots,
          brief: doc.brief,
          style: doc.style,
          entityIds: doc.entityIds,
          look_preset_ids: [],
          aspectRatio: doc.aspectRatio,
          setupStage: doc.setupStage,
          genre: doc.genre,
          directorModel: doc.directorModel,
          imageModel: doc.imageModel,
          videoModel: doc.videoModel,
          importSource: null,
          setupShotCount: 6,
          setupDirectedFrom: null,
          ...(doc.one_take && { one_take: doc.one_take })
        };
      };

      // Part 1: Editor autosaves a board title change (omitting
      // scene_clip_claims and carrying normalized keyframe_ready) while an
      // active scene-clip render is in flight.
      const board = await makeBoard([
        shot("s1", 0),
        shot("s2", 1),
        shot("s3", 2, { scene_id: "other" })
      ]);
      const context = ctx();
      let resolveRender!: (bytes: Uint8Array) => void;
      const renderGate = new Promise<Uint8Array>((resolve) => {
        resolveRender = resolve;
      });
      let enteredResolve!: () => void;
      const entered = new Promise<void>((resolve) => {
        enteredResolve = resolve;
      });
      context.runProviderPrediction.mockImplementationOnce(async () => {
        enteredResolve();
        return renderGate;
      });

      const renderPromise = render(context, { storyboard_id: board.id });
      await entered;

      const claimedRow = (await Storyboard.findById(board.id))!;
      const initialClaim = (await read(board.id)).scene_clip_claims?.[0];
      expect(initialClaim).toBeDefined();

      // Simulate editor autosave changing board title and editing unrelated shot.
      const savedByEditor = await saveDocument({
        kind: "storyboard",
        id: board.id,
        userId: "u1",
        baseUpdatedAt: claimedRow.updated_at,
        body: {
          name: "Renamed During Render",
          document: editorPayloadFromRow(
            claimedRow,
            claimedRow.toDocument().shots.map((entry) =>
              entry.id === "s3"
                ? { ...entry, action: "unrelated shot edited" }
                : entry
            )
          )
        }
      });

      // (a) scene_clip_claims is preserved on the server alongside the title edit.
      expect(savedByEditor.row.name).toBe("Renamed During Render");
      const afterAutosave = await read(board.id);
      expect(afterAutosave.scene_clip_claims).toEqual([initialClaim]);
      expect(afterAutosave.shots.map((s) => s.status)).toEqual([
        "clip_generating",
        "clip_generating",
        "keyframe_ready"
      ]);

      // (b) Lease renewal continues succeeding past the initial TTL and an
      // independent worker skips without paying.
      for (let i = 0; i < 4; i++) {
        await vi.advanceTimersByTimeAsync(SCENE_CLIP_LEASE_RENEW_INTERVAL_MS);
      }
      const afterRenewal = await read(board.id);
      expect(afterRenewal.scene_clip_claims).toHaveLength(1);
      expect(afterRenewal.scene_clip_claims![0].claim_id).toBe(
        initialClaim!.claim_id
      );
      expect(afterRenewal.scene_clip_claims![0].lease_until).toBeGreaterThan(
        initialClaim!.lease_until
      );

      const workerB = ctx();
      const resB = await render(workerB, { storyboard_id: board.id });
      expect(resB.rendered).toBe(0);
      expect(resB.skipped).toEqual([
        { shot_ids: ["s1", "s2"], reason: "rendering" }
      ]);
      expect(workerB.runProviderPrediction).not.toHaveBeenCalled();

      // (c) Render lands as active (NOT waits_for_pick) and (d) removes claim.
      resolveRender(MP4);
      const resA = await renderPromise;
      expect(resA.rendered).toBe(1);
      expect(resA.failed).toBe(0);
      expect(resA.results?.[0]?.waits_for_pick).toBeUndefined();
      expect(resA.results?.[0]?.stale).toBeUndefined();

      const finalRow = (await Storyboard.findById(board.id))!;
      expect(finalRow.name).toBe("Renamed During Render");
      const finalDoc = await read(board.id);
      expect(finalDoc.scene_clip_claims).toBeUndefined();
      expect(finalDoc.shots[0].clip?.asset_id).toBe(
        resA.results?.[0]?.asset_id
      );
      expect(finalDoc.shots[0].clip_versions?.[0]?.waits_for_pick).toBeUndefined();
      expect(finalDoc.shots[1].covered_by?.shot_id).toBe("s1");
      expect(finalDoc.shots.map((s) => s.status)).toEqual([
        "rendered",
        "rendered",
        "keyframe_ready"
      ]);
      expect(finalDoc.shots[2].action).toBe("unrelated shot edited");

      // (e1) Deleting a claimed shot via editor save clears the preserved claim.
      const boardDelete = await makeBoard([shot("s1", 0), shot("s2", 1)]);
      const ctxDelete = ctx();
      let resolveDeleteRender!: (bytes: Uint8Array) => void;
      const deleteGate = new Promise<Uint8Array>((resolve) => {
        resolveDeleteRender = resolve;
      });
      let enteredDeleteResolve!: () => void;
      const enteredDelete = new Promise<void>((resolve) => {
        enteredDeleteResolve = resolve;
      });
      ctxDelete.runProviderPrediction.mockImplementationOnce(async () => {
        enteredDeleteResolve();
        return deleteGate;
      });
      const deleteRun = render(ctxDelete, { storyboard_id: boardDelete.id });
      await enteredDelete;
      const deleteRow = (await Storyboard.findById(boardDelete.id))!;
      await saveDocument({
        kind: "storyboard",
        id: boardDelete.id,
        userId: "u1",
        baseUpdatedAt: deleteRow.updated_at,
        body: {
          document: editorPayloadFromRow(deleteRow, [
            deleteRow.toDocument().shots[0]
          ])
        }
      });
      expect((await read(boardDelete.id)).scene_clip_claims).toBeUndefined();
      await vi.advanceTimersByTimeAsync(SCENE_CLIP_LEASE_RENEW_INTERVAL_MS);
      expect((await read(boardDelete.id)).scene_clip_claims).toBeUndefined();
      resolveDeleteRender(MP4);
      const deleteRes = await deleteRun;
      expect(deleteRes.results?.[0]?.waits_for_pick).toBe(true);
      expect((await read(boardDelete.id)).scene_clip_claims).toBeUndefined();

      // (e2) Replacing owner_shot_id's active clip via editor save clears the
      // preserved claim and forces late landing into waits_for_pick.
      const boardReplace = await makeBoard([shot("s1", 0), shot("s2", 1)]);
      const ctxReplace = ctx();
      let resolveReplaceRender!: (bytes: Uint8Array) => void;
      const replaceGate = new Promise<Uint8Array>((resolve) => {
        resolveReplaceRender = resolve;
      });
      let enteredReplaceResolve!: () => void;
      const enteredReplace = new Promise<void>((resolve) => {
        enteredReplaceResolve = resolve;
      });
      ctxReplace.runProviderPrediction.mockImplementationOnce(async () => {
        enteredReplaceResolve();
        return replaceGate;
      });
      const replaceRun = render(ctxReplace, { storyboard_id: boardReplace.id });
      await enteredReplace;
      const replaceRow = (await Storyboard.findById(boardReplace.id))!;
      const replaceShots = replaceRow.toDocument().shots;
      await saveDocument({
        kind: "storyboard",
        id: boardReplace.id,
        userId: "u1",
        baseUpdatedAt: replaceRow.updated_at,
        body: {
          document: editorPayloadFromRow(replaceRow, [
            {
              ...replaceShots[0],
              status: "rendered",
              clip: {
                type: "video",
                asset_id: "user-replaced-clip",
                uri: "asset://user-replaced-clip"
              }
            },
            replaceShots[1]
          ])
        }
      });
      expect((await read(boardReplace.id)).scene_clip_claims).toBeUndefined();
      await vi.advanceTimersByTimeAsync(SCENE_CLIP_LEASE_RENEW_INTERVAL_MS);
      expect((await read(boardReplace.id)).scene_clip_claims).toBeUndefined();

      resolveReplaceRender(MP4);
      const replaceRes = await replaceRun;
      expect(replaceRes.results?.[0]).toMatchObject({
        ok: true,
        waits_for_pick: true,
        stale: true
      });
      const replacedDoc = await read(boardReplace.id);
      expect(replacedDoc.scene_clip_claims).toBeUndefined();
      expect(replacedDoc.shots[0].clip?.asset_id).toBe("user-replaced-clip");
      expect(replacedDoc.shots[0].status).toBe("rendered");
      expect(replacedDoc.shots[0].clip_versions).toHaveLength(2);
      expect(replacedDoc.shots[0].clip_versions?.[1]).toMatchObject({
        asset_id: replaceRes.results?.[0]?.asset_id,
        waits_for_pick: true
      });
    } finally {
      vi.useRealTimers();
    }
  });
});
