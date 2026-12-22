import { describe, it, expect, beforeEach, vi } from "vitest";
import { ProcessingContext } from "@nodetool-ai/runtime";
import {
  Asset,
  ModelObserver,
  Script,
  Storyboard,
  initTestDb
} from "@nodetool-ai/models";
import type { Shot } from "@nodetool-ai/protocol";
import { withGenerationSeam } from "./_helpers/generation-seam.js";
import { createCapabilityRun, UNGATED } from "../src/capabilities/invoke.js";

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

interface Answer {
  rendered?: number;
  blocked: { shot_ids: string[]; blockers: string[] }[];
  skipped: { shot_ids: string[]; reason: string }[];
  single_shot_ids: string[];
  scene_clips?: { shot_ids: string[]; duration_seconds: number }[];
}

const render = async (
  context: ProcessingContext,
  params: Record<string, unknown>
): Promise<Answer> =>
  (await createCapabilityRun({ context, gate: UNGATED }).invoke(
    "render_storyboard_scene_clips",
    params
  )) as Answer;

const read = async (id: string) =>
  (await Storyboard.findById(id))!.toDocument() as unknown as {
    shots: Shot[];
    scene_clips?: { shot_ids: string[] }[];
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
    expect(first.clip_versions?.[1]).toMatchObject({
      take: {
        from_asset_id: before[0].clip?.asset_id,
        direction: "The clock lies flat."
      },
      covers: [{ shot_id: "s1" }, { shot_id: "s2" }]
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
});
