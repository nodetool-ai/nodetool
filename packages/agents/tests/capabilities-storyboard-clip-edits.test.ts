/**
 * `edit_storyboard_clip_range` against a real board row and real media, with a
 * fake video editing provider: only the range is sent, the result is not a
 * take, and keeping leaves the original beside the composed clip.
 */
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { Asset, ModelObserver, Storyboard, initTestDb } from "@nodetool-ai/models";
import type { Shot } from "@nodetool-ai/protocol";
import type { ProcessingContext } from "@nodetool-ai/runtime";
import { probeDurationSec } from "@nodetool-ai/runtime/media";
import { generateMedia } from "@nodetool-ai/runtime/media/testing";
import { createCapabilityRun, UNGATED } from "../src/capabilities/invoke.js";
import { module as storyboards } from "../src/capabilities/storyboards.js";
import { withGenerationSeam } from "./_helpers/generation-seam.js";

let dir: string;
let base: Uint8Array;
let answer: Uint8Array;

async function make(name: string, color: string, seconds: number) {
  const outPath = path.join(dir, name);
  await generateMedia({
    outPath,
    video: { source: `color=c=${color}:size=128x72:rate=24:duration=${seconds}` }
  });
  return new Uint8Array(await readFile(outPath));
}

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "range-edit-capability-"));
  base = await make("base.mp4", "blue", 6);
  answer = await make("answer.mp4", "red", 2);
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

const stored = new Map<string, Uint8Array>();

function ctx(tasks = ["video_to_video", "video_to_video_reference"]) {
  const context = {
    userId: "u1",
    signal: new AbortController().signal,
    runProviderPrediction: vi.fn(async () => answer),
    getProvider: vi.fn(async () => ({
      getAvailableVideoModels: async () => [
        { id: "edit-1", name: "Edit", provider: "fake", supportedTasks: tasks }
      ]
    })),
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
        stored.set(asset.id, args.content);
        return asset;
      }
    ),
    resolveAssetBytes: vi.fn(async (uri: string) => ({
      bytes: stored.get(uri.replace("asset://", "").split(".")[0]),
      attempts: []
    }))
  };
  return withGenerationSeam(context) as unknown as ProcessingContext & {
    runProviderPrediction: ReturnType<typeof vi.fn>;
  };
}

let boardId: string;

beforeEach(async () => {
  initTestDb();
  ModelObserver.clear();
  stored.clear();
  stored.set("base-clip", base);
  const clip = { type: "video", asset_id: "base-clip", duration: 6 };
  const shots: Shot[] = [
    {
      type: "shot",
      id: "owner",
      index: 0,
      action: "a",
      status: "rendered",
      clip: clip as Shot["clip"]
    },
    {
      type: "shot",
      id: "covered",
      index: 1,
      action: "b",
      status: "rendered",
      covered_by: { shot_id: "owner", start_seconds: 3, end_seconds: 5 }
    } as Shot
  ];
  const board = await Storyboard.create<Storyboard>({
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
      videoModel: { type: "video_model", id: "edit-1", provider: "fake" }
    })
  });
  boardId = board.id;
});

const invoke = (context: ProcessingContext, params: Record<string, unknown>) =>
  createCapabilityRun({ context, gate: UNGATED }).invoke(
    "edit_storyboard_clip_range",
    { storyboard_id: boardId, target: "covered", ...params }
  ) as Promise<Record<string, unknown>>;

const owner = async (): Promise<Shot> => {
  const row = await Storyboard.findById(boardId);
  return row!.toDocument().shots[0] as Shot;
};

it("is part of the storyboards module", () => {
  expect(storyboards.exports.map((e) => e.spec.name)).toContain(
    "edit_storyboard_clip_range"
  );
});

describe("edit_storyboard_clip_range", () => {
  it("edits only the shot's window, keeps it beside the original, and undoes it", async () => {
    const context = ctx();
    const added = await invoke(context, {
      action: "add",
      comment: "remove the cup"
    });
    expect(added).toMatchObject({
      ok: true,
      shot_id: "owner",
      start_seconds: 3,
      end_seconds: 5,
      status: "open"
    });
    const editId = added["edit_id"] as string;

    const ran = await invoke(context, { action: "run", edit_id: editId });
    expect(ran).toMatchObject({ ok: true, status: "ready" });
    const request = context.runProviderPrediction.mock.calls[0]?.[0] as {
      capability: string;
      params: { video: Uint8Array; referenceImages?: unknown };
    };
    expect(request.capability).toBe("video_to_video");
    expect(await probeDurationSec(request.params.video)).toBeCloseTo(2, 1);
    expect(request.params.referenceImages).toBeUndefined();
    // The result is neither a take nor the selected clip.
    let shot = await owner();
    expect(shot.clip?.asset_id).toBe("base-clip");
    expect(shot.clip_versions ?? []).toHaveLength(0);

    const kept = await invoke(context, { action: "keep", edit_id: editId });
    expect(kept).toMatchObject({ ok: true });
    shot = await owner();
    expect(shot.clip?.asset_id).not.toBe("base-clip");
    expect(shot.clip?.composed_from).toEqual({
      base_asset_id: "base-clip",
      edit_ids: [editId]
    });
    expect(shot.clip_versions?.map((v) => v.asset_id)).toContain("base-clip");
    expect(
      await probeDurationSec(stored.get(shot.clip!.asset_id as string)!)
    ).toBeCloseTo(6, 1);

    await invoke(context, { action: "discard", edit_id: editId });
    shot = await owner();
    expect(shot.clip?.asset_id).toBe("base-clip");
    expect(shot.clip_edits).toEqual([]);
  });

  it("refuses a model that does not edit video, before spending", async () => {
    const context = ctx(["text_to_video"]);
    const added = await invoke(context, { action: "add", comment: "x" });
    const result = await invoke(context, {
      action: "run",
      edit_id: added["edit_id"]
    });
    expect(result["error"]).toContain("not listed as a model that edits video");
    expect(context.runProviderPrediction).not.toHaveBeenCalled();
  });

  it("marks the edit failed when the model call fails", async () => {
    const context = ctx();
    context.runProviderPrediction.mockRejectedValue(new Error("quota"));
    const added = await invoke(context, { action: "add", comment: "x" });
    const result = await invoke(context, {
      action: "run",
      edit_id: added["edit_id"]
    });
    expect(result["error"]).toContain("quota");
    expect((await owner()).clip_edits?.[0]).toMatchObject({
      status: "failed"
    });
  });

  const ran = async (context: ReturnType<typeof ctx>) => {
    const added = await invoke(context, { action: "add", comment: "x" });
    const editId = added["edit_id"] as string;
    const result = await invoke(context, { action: "run", edit_id: editId });
    return { editId, result };
  };

  it("keeps the earlier result when another run fails", async () => {
    const context = ctx();
    const { editId } = await ran(context);
    const first = (await owner()).clip_edits?.[0]?.result_asset_id;
    context.runProviderPrediction.mockRejectedValue(new Error("quota"));
    const again = await invoke(context, { action: "run", edit_id: editId });
    expect(again["error"]).toContain("quota");
    const edit = (await owner()).clip_edits?.[0];
    expect(edit).toMatchObject({
      status: "ready",
      result_asset_id: first,
      failure_reason: expect.stringContaining("quota")
    });
    expect(edit?.run).toBeUndefined();
  });

  it("fits a paid answer again without paying, after a failed fit", async () => {
    const context = ctx();
    context.runProviderPrediction.mockResolvedValue(
      new Uint8Array([1, 2, 3])
    );
    const { editId, result } = await ran(context);
    expect(result["error"]).toBeDefined();
    const failed = (await owner()).clip_edits?.[0];
    expect(failed).toMatchObject({
      status: "failed",
      run: { range_seconds: 2, raw_asset_id: expect.any(String) }
    });
    // The stored answer reads back whole this time.
    stored.set(failed!.run!.raw_asset_id as string, answer);
    const fitted = await invoke(context, { action: "run", edit_id: editId });
    expect(fitted).toMatchObject({ ok: true, status: "ready" });
    expect(context.runProviderPrediction).toHaveBeenCalledTimes(1);
  });

  it("stops an edit a killed process left rendering", async () => {
    const context = ctx();
    const added = await invoke(context, { action: "add", comment: "x" });
    const row = await Storyboard.findById(boardId);
    const document = row!.toDocument();
    const stuck = document.shots[0]!.clip_edits![0]!;
    stuck.status = "rendering";
    stuck.run = {
      request_id: "gone",
      started_at: new Date().toISOString(),
      source_edit_ids: [],
      slice_seconds: 2,
      offset_seconds: 0,
      range_seconds: 2
    };
    row!.document = JSON.stringify(document);
    await row!.save();

    const refused = await invoke(context, {
      action: "run",
      edit_id: added["edit_id"]
    });
    expect(refused["error"]).toContain("stop");
    const stopped = await invoke(context, {
      action: "stop",
      edit_id: added["edit_id"]
    });
    expect(stopped).toMatchObject({ ok: true, status: "failed" });
  });

  it("warns when a result was made without an overlapping kept edit", async () => {
    const context = ctx();
    const first = await ran(context);
    const second = await ran(context);
    await invoke(context, { action: "keep", edit_id: first.editId });
    const listed = (await invoke(context, { action: "list" })) as {
      edits: Array<{ edit_id: string; warning?: string }>;
    };
    expect(
      listed.edits.find((e) => e.edit_id === second.editId)?.warning
    ).toContain(first.editId);
    const kept = await invoke(context, {
      action: "keep",
      edit_id: second.editId
    });
    expect(kept["warning"]).toContain(first.editId);
  });
});
