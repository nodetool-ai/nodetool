/**
 * `edit_storyboard_clip_range` against a real board row and real media, with a
 * fake video editing provider: only the range is sent, the result is not a
 * take, and keeping leaves the original beside the composed clip.
 */
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  Asset,
  ModelObserver,
  Prediction,
  Storyboard,
  initTestDb
} from "@nodetool-ai/models";
import { clipHoldsKeptEdits, type Shot } from "@nodetool-ai/protocol";
import type { ProcessingContext } from "@nodetool-ai/runtime";
import { probeDurationSec } from "@nodetool-ai/runtime/media";
import { generateMedia } from "@nodetool-ai/runtime/media/testing";
import { createCapabilityRun, UNGATED } from "../src/capabilities/invoke.js";
import { module as storyboards } from "../src/capabilities/storyboards.js";
import { editStoryboardClipRangeSpec } from "../src/capabilities/storyboards.specs.js";
import { withGenerationSeam } from "./_helpers/generation-seam.js";

let dir: string;
let base: Uint8Array;
let answer: Uint8Array;
let answer5s: Uint8Array;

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
  answer5s = await make("answer5s.mp4", "green", 5);
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

afterEach(() => {
  vi.restoreAllMocks();
});

const stored = new Map<string, Uint8Array>();

function ctx(
  tasks = ["video_to_video", "video_to_video_reference"],
  durations?: number[]
) {
  const context = {
    userId: "u1",
    signal: new AbortController().signal,
    runProviderPrediction: vi.fn(async () => answer),
    getProvider: vi.fn(async () => ({
      getAvailableVideoModels: async () => [
        {
          id: "edit-1",
          name: "Edit",
          provider: "fake",
          supportedTasks: tasks,
          ...(durations && { durations })
        }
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
    getProvider: ReturnType<typeof vi.fn>;
    createAsset: ReturnType<typeof vi.fn>;
    resolveAssetBytes: ReturnType<typeof vi.fn>;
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

  const deferred = <T = void>() => {
    let resolve!: (value: T | PromiseLike<T>) => void;
    const promise = new Promise<T>((res) => {
      resolve = res;
    });
    return { promise, resolve };
  };

  const mutateOwner = async (mutate: (shot: Shot) => void): Promise<void> => {
    const row = await Storyboard.findById(boardId);
    const document = row!.toDocument();
    mutate(document.shots[0] as Shot);
    row!.document = JSON.stringify(document);
    await row!.save();
  };

  it("rejects concurrent run requests inside CAS before paying twice (F3)", async () => {
    const context = ctx();
    const added = await invoke(context, { action: "add", comment: "fix cup" });
    const editId = added["edit_id"] as string;

    const bothLookedUp = deferred();
    let lookups = 0;
    context.getProvider.mockImplementation(async () => ({
      getAvailableVideoModels: async () => {
        lookups += 1;
        if (lookups === 2) bothLookedUp.resolve();
        await bothLookedUp.promise;
        return [
          {
            id: "edit-1",
            name: "Edit",
            provider: "fake",
            supportedTasks: ["video_to_video", "video_to_video_reference"]
          }
        ];
      }
    }));

    const [first, second] = await Promise.all([
      invoke(context, { action: "run", edit_id: editId }),
      invoke(context, { action: "run", edit_id: editId })
    ]);

    expect(context.runProviderPrediction).toHaveBeenCalledTimes(1);
    const results = [first, second];
    const winner = results.find((r) => r["ok"] === true);
    const loser = results.find((r) => typeof r["error"] === "string");
    expect(winner).toMatchObject({
      ok: true,
      attached: true,
      status: "ready",
      result_asset_id: expect.any(String)
    });
    expect(loser?.["error"]).toContain("rendering");
    expect((await owner()).clip_edits?.[0]?.result_asset_id).toBe(
      winner?.["result_asset_id"]
    );
  });

  it("rejects a stalled concurrent run from open after another run completes to ready, while intentional rerenders still succeed (F3)", async () => {
    const context = ctx();
    const added = await invoke(context, { action: "add", comment: "fix cup" });
    const editId = added["edit_id"] as string;

    const bothObserved = deferred();
    const releaseStalled = deferred();
    let lookups = 0;
    context.getProvider.mockImplementation(async () => ({
      getAvailableVideoModels: async () => {
        lookups += 1;
        if (lookups === 1) {
          await bothObserved.promise;
        } else if (lookups === 2) {
          bothObserved.resolve();
          await releaseStalled.promise;
        }
        return [
          {
            id: "edit-1",
            name: "Edit",
            provider: "fake",
            supportedTasks: ["video_to_video", "video_to_video_reference"]
          }
        ];
      }
    }));

    const firstPromise = invoke(context, { action: "run", edit_id: editId });
    const secondPromise = invoke(context, { action: "run", edit_id: editId });

    // Let Request A finish all the way to `ready` before Request B reaches acquisition.
    const first = await firstPromise;
    expect(first).toMatchObject({
      ok: true,
      attached: true,
      status: "ready",
      result_asset_id: expect.any(String)
    });
    expect((await owner()).clip_edits?.[0]).toMatchObject({
      status: "ready",
      result_asset_id: first["result_asset_id"]
    });

    releaseStalled.resolve();
    const second = await secondPromise;

    expect(second["ok"]).not.toBe(true);
    expect(second["error"]).toContain("already completed");
    expect(context.runProviderPrediction).toHaveBeenCalledTimes(1);
    expect((await owner()).clip_edits?.[0]).toMatchObject({
      status: "ready",
      result_asset_id: first["result_asset_id"]
    });

    // An intentional rerender that observes the ready edit still succeeds.
    const rerendered = await invoke(context, {
      action: "run",
      edit_id: editId
    });
    expect(rerendered).toMatchObject({
      ok: true,
      attached: true,
      status: "ready",
      result_asset_id: expect.any(String)
    });
    expect(rerendered["result_asset_id"]).not.toBe(first["result_asset_id"]);
    expect(context.runProviderPrediction).toHaveBeenCalledTimes(2);
  });

  it("rejects a stalled concurrent rerender from ready when another rerender finishes first (F3)", async () => {
    const context = ctx();
    const initial = await ran(context);
    const initialResultId = (await owner()).clip_edits?.[0]?.result_asset_id;
    expect(initialResultId).toBeTruthy();
    context.runProviderPrediction.mockClear();

    const bothObserved = deferred();
    const releaseStalled = deferred();
    let lookups = 0;
    context.getProvider.mockImplementation(async () => ({
      getAvailableVideoModels: async () => {
        lookups += 1;
        if (lookups === 1) {
          await bothObserved.promise;
        } else if (lookups === 2) {
          bothObserved.resolve();
          await releaseStalled.promise;
        }
        return [
          {
            id: "edit-1",
            name: "Edit",
            provider: "fake",
            supportedTasks: ["video_to_video", "video_to_video_reference"]
          }
        ];
      }
    }));

    const firstPromise = invoke(context, {
      action: "run",
      edit_id: initial.editId
    });
    const secondPromise = invoke(context, {
      action: "run",
      edit_id: initial.editId
    });

    const first = await firstPromise;
    expect(first).toMatchObject({
      ok: true,
      attached: true,
      status: "ready",
      result_asset_id: expect.any(String)
    });
    expect(first["result_asset_id"]).not.toBe(initialResultId);

    releaseStalled.resolve();
    const second = await secondPromise;

    expect(second["ok"]).not.toBe(true);
    expect(second["error"]).toContain("already completed");
    expect(context.runProviderPrediction).toHaveBeenCalledTimes(1);
    expect((await owner()).clip_edits?.[0]?.result_asset_id).toBe(
      first["result_asset_id"]
    );
  });

  it("aborts before trimming, reference prep, and renderMedia when stopped during source composition (F4)", async () => {
    const context = ctx();
    const frameAsset = await Asset.create<Asset>({
      user_id: "u1",
      name: "frame.png",
      content_type: "image/png"
    });
    stored.set(frameAsset.id, new Uint8Array([137, 80, 78, 71]));

    const first = await ran(context);
    await invoke(context, { action: "keep", edit_id: first.editId });
    // Force edit 2 to re-compose the source clip even though edit 1 is kept.
    await mutateOwner((shot) => {
      shot.clip = {
        type: "video",
        asset_id: "base-clip",
        duration: 6
      } as Shot["clip"];
    });

    const added = await invoke(context, {
      action: "add",
      comment: "second fix",
      frame_asset_id: frameAsset.id
    });
    const edit2Id = added["edit_id"] as string;

    context.runProviderPrediction.mockClear();
    context.resolveAssetBytes.mockClear();
    const baseCreateAsset = context.createAsset.getMockImplementation()!;
    context.createAsset.mockImplementation(
      async (args: {
        name: string;
        contentType: string;
        content: Uint8Array;
      }) => {
        if (args.name === "Edited clip") {
          await invoke(context, { action: "stop", edit_id: edit2Id });
        }
        return baseCreateAsset(args);
      }
    );

    const result = await invoke(context, { action: "run", edit_id: edit2Id });
    expect(result["error"]).toBeDefined();
    expect(result["ok"]).not.toBe(true);
    expect(context.runProviderPrediction).not.toHaveBeenCalled();
    expect(
      context.resolveAssetBytes.mock.calls.some(([uri]: [string]) =>
        uri.includes(frameAsset.id)
      )
    ).toBe(false);
    const savedEdit = (await owner()).clip_edits?.find((e) => e.id === edit2Id);
    expect(savedEdit).toMatchObject({
      status: "failed",
      failure_reason: "Stopped."
    });
  });

  it("aborts before renderMedia when stopped during reference preparation (F4)", async () => {
    const context = ctx();
    const frameAsset = await Asset.create<Asset>({
      user_id: "u1",
      name: "frame.png",
      content_type: "image/png"
    });
    stored.set(frameAsset.id, new Uint8Array([137, 80, 78, 71]));

    const added = await invoke(context, {
      action: "add",
      comment: "fix with frame",
      frame_asset_id: frameAsset.id
    });
    const editId = added["edit_id"] as string;

    const baseResolve = context.resolveAssetBytes.getMockImplementation()!;
    context.resolveAssetBytes.mockImplementation(async (uri: string) => {
      if (uri.includes(frameAsset.id)) {
        await invoke(context, { action: "stop", edit_id: editId });
      }
      return baseResolve(uri);
    });

    const result = await invoke(context, { action: "run", edit_id: editId });
    expect(result["error"]).toBeDefined();
    expect(result["ok"]).not.toBe(true);
    expect(context.runProviderPrediction).not.toHaveBeenCalled();
    expect((await owner()).clip_edits?.[0]).toMatchObject({
      status: "failed",
      failure_reason: "Stopped."
    });
  });

  it("reports attached: false and recoverable assets when discarded mid-fit (F5)", async () => {
    const context = ctx();
    const added = await invoke(context, { action: "add", comment: "fix cup" });
    const editId = added["edit_id"] as string;

    const baseCreateAsset = context.createAsset.getMockImplementation()!;
    context.createAsset.mockImplementation(
      async (args: {
        name: string;
        contentType: string;
        content: Uint8Array;
      }) => {
        if (args.name === "Clip edit") {
          await invoke(context, { action: "discard", edit_id: editId });
        }
        return baseCreateAsset(args);
      }
    );

    const result = await invoke(context, { action: "run", edit_id: editId });
    expect(result).toMatchObject({
      ok: false,
      attached: false,
      status: "discarded",
      raw_asset_id: expect.any(String),
      result_asset_id: expect.any(String)
    });
    expect(stored.get(result["raw_asset_id"] as string)).toBeDefined();
    expect(stored.get(result["result_asset_id"] as string)).toBeDefined();
    expect((await owner()).clip_edits).toEqual([]);
  });

  it("reports attached: false when superseded mid-fit by another run (F5)", async () => {
    const context = ctx();
    const added = await invoke(context, { action: "add", comment: "fix cup" });
    const editId = added["edit_id"] as string;

    const baseCreateAsset = context.createAsset.getMockImplementation()!;
    context.createAsset.mockImplementation(
      async (args: {
        name: string;
        contentType: string;
        content: Uint8Array;
      }) => {
        if (args.name === "Clip edit") {
          await mutateOwner((shot) => {
            const target = shot.clip_edits?.find((e) => e.id === editId);
            if (target) {
              target.status = "rendering";
              target.run = {
                request_id: "newer-req",
                started_at: new Date().toISOString(),
                source_edit_ids: [],
                slice_seconds: 2,
                offset_seconds: 0,
                range_seconds: 2
              };
            }
          });
        }
        return baseCreateAsset(args);
      }
    );

    const result = await invoke(context, { action: "run", edit_id: editId });
    expect(result).toMatchObject({
      ok: false,
      attached: false,
      status: "superseded",
      raw_asset_id: expect.any(String),
      result_asset_id: expect.any(String)
    });
    expect((await owner()).clip_edits?.[0]).toMatchObject({
      status: "rendering",
      run: { request_id: "newer-req" }
    });
  });

  it("does not let a delayed stop clobber a newer run (F6)", async () => {
    const context = ctx();
    const added = await invoke(context, { action: "add", comment: "fix cup" });
    const editId = added["edit_id"] as string;
    await mutateOwner((shot) => {
      const target = shot.clip_edits![0]!;
      target.status = "rendering";
      target.run = {
        request_id: "req-1",
        started_at: new Date().toISOString(),
        source_edit_ids: [],
        slice_seconds: 2,
        offset_seconds: 0,
        range_seconds: 2
      };
    });

    vi.spyOn(Prediction, "byRequestIds").mockImplementationOnce(async () => {
      await mutateOwner((shot) => {
        const target = shot.clip_edits![0]!;
        target.result_asset_id = "res-1";
        target.status = "rendering";
        target.run = {
          request_id: "req-2",
          started_at: new Date().toISOString(),
          source_edit_ids: [],
          slice_seconds: 2,
          offset_seconds: 0,
          range_seconds: 2,
          raw_asset_id: "raw-2"
        };
      });
      return [];
    });

    const stopped = await invoke(context, { action: "stop", edit_id: editId });
    expect(stopped["error"]).toBeDefined();
    expect(stopped["ok"]).not.toBe(true);
    expect((await owner()).clip_edits?.[0]).toMatchObject({
      status: "rendering",
      result_asset_id: "res-1",
      run: { request_id: "req-2", raw_asset_id: "raw-2" }
    });
  });

  it("preserves raw_asset_id recorded concurrently while stop awaits lookup (F6)", async () => {
    const context = ctx();
    const added = await invoke(context, { action: "add", comment: "fix cup" });
    const editId = added["edit_id"] as string;
    await mutateOwner((shot) => {
      const target = shot.clip_edits![0]!;
      target.status = "rendering";
      target.run = {
        request_id: "req-1",
        started_at: new Date().toISOString(),
        source_edit_ids: [],
        slice_seconds: 2,
        offset_seconds: 0,
        range_seconds: 2
      };
    });

    vi.spyOn(Prediction, "byRequestIds").mockImplementationOnce(async () => {
      await mutateOwner((shot) => {
        const target = shot.clip_edits![0]!;
        target.run = { ...target.run!, raw_asset_id: "paid-raw-1" };
      });
      return [];
    });

    const stopped = await invoke(context, { action: "stop", edit_id: editId });
    expect(stopped).toMatchObject({
      ok: true,
      status: "failed",
      unfitted_result: expect.any(String)
    });
    expect((await owner()).clip_edits?.[0]).toMatchObject({
      status: "failed",
      failure_reason: "Stopped.",
      run: { request_id: "req-1", raw_asset_id: "paid-raw-1" }
    });
  });

  it("recomposes when concurrent keep operations change kept edits (F7)", async () => {
    const context = ctx();
    const addA = await invoke(context, {
      action: "add",
      start_seconds: 0,
      end_seconds: 2,
      comment: "fix A"
    });
    const addB = await invoke(context, {
      action: "add",
      start_seconds: 3,
      end_seconds: 5,
      comment: "fix B"
    });
    const editA = addA["edit_id"] as string;
    const editB = addB["edit_id"] as string;
    await invoke(context, { action: "run", edit_id: editA });
    await invoke(context, { action: "run", edit_id: editB });

    const bothComposed = deferred();
    const releaseB = deferred();
    const composedIds: string[] = [];
    let composeCount = 0;
    const baseCreateAsset = context.createAsset.getMockImplementation()!;
    context.createAsset.mockImplementation(
      async (args: {
        name: string;
        contentType: string;
        content: Uint8Array;
      }) => {
        const created = (await baseCreateAsset(args)) as Asset;
        if (args.name === "Edited clip") {
          composeCount += 1;
          composedIds.push(created.id);
          if (composeCount === 1) {
            await bothComposed.promise;
          } else if (composeCount === 2) {
            bothComposed.resolve();
            await releaseB.promise;
          }
        }
        return created;
      }
    );

    const keepA = invoke(context, { action: "keep", edit_id: editA });
    const keepB = invoke(context, { action: "keep", edit_id: editB });
    const resA = await keepA;
    releaseB.resolve();
    const resB = await keepB;

    expect(resA).toMatchObject({ ok: true });
    expect(resB).toMatchObject({ ok: true });
    expect(composeCount).toBe(3);

    const shot = await owner();
    expect(clipHoldsKeptEdits(shot.clip, shot.clip_edits ?? [])).toBe(true);
    expect(shot.clip?.composed_from).toEqual({
      base_asset_id: "base-clip",
      edit_ids: [editA, editB]
    });
    expect(shot.clip?.asset_id).toBe(composedIds[2]);
  });

  it("returns a conflict instead of saving mismatched composition after repeated concurrent changes (F7)", async () => {
    const context = ctx();
    const ids: string[] = [];
    for (const [start, end] of [
      [0, 2],
      [2, 4],
      [4, 6],
      [0, 2]
    ]) {
      const added = await invoke(context, {
        action: "add",
        start_seconds: start,
        end_seconds: end,
        comment: `fix ${start}-${end}`
      });
      const id = added["edit_id"] as string;
      await invoke(context, { action: "run", edit_id: id });
      ids.push(id);
    }

    let attempt = 0;
    const baseCreateAsset = context.createAsset.getMockImplementation()!;
    context.createAsset.mockImplementation(
      async (args: {
        name: string;
        contentType: string;
        content: Uint8Array;
      }) => {
        if (args.name === "Edited clip") {
          const concurrentEditId = ids[attempt + 1];
          attempt += 1;
          if (concurrentEditId) {
            await mutateOwner((shot) => {
              const other = shot.clip_edits?.find(
                (e) => e.id === concurrentEditId
              );
              if (other) other.status = "kept";
            });
          }
        }
        return baseCreateAsset(args);
      }
    );

    const result = await invoke(context, { action: "keep", edit_id: ids[0] });
    expect(result["error"]).toContain("concurrently");
    expect(result["ok"]).not.toBe(true);
    const edit0 = (await owner()).clip_edits?.find((e) => e.id === ids[0]);
    expect(edit0?.status).toBe("ready");
  });

  it("recomposes when discarding a kept edit while another edit is kept concurrently (F7)", async () => {
    const context = ctx();
    const addA = await invoke(context, {
      action: "add",
      start_seconds: 0,
      end_seconds: 2,
      comment: "fix A"
    });
    const addB = await invoke(context, {
      action: "add",
      start_seconds: 3,
      end_seconds: 5,
      comment: "fix B"
    });
    const editA = addA["edit_id"] as string;
    const editB = addB["edit_id"] as string;
    await invoke(context, { action: "run", edit_id: editA });
    await invoke(context, { action: "run", edit_id: editB });
    await invoke(context, { action: "keep", edit_id: editA });

    // Start discarding A (which currently sees only A kept, so it plans to
    // restore base without composing). While discard is about to patch, keep B
    // commits first so B is now kept and discarding A must compose [B]!
    const origUpdate = Storyboard.updateFieldsIfUnchanged.bind(Storyboard);
    let intercepted = false;
    const spy = vi
      .spyOn(Storyboard, "updateFieldsIfUnchanged")
      .mockImplementation(async (id, expected, fields, meta) => {
        if (!intercepted) {
          intercepted = true;
          spy.mockImplementation(origUpdate);
          await invoke(context, { action: "keep", edit_id: editB });
        }
        return origUpdate(id, expected, fields, meta);
      });

    const discarded = await invoke(context, {
      action: "discard",
      edit_id: editA
    });
    expect(discarded).toMatchObject({ ok: true });
    const shot = await owner();
    expect(shot.clip_edits?.map((e) => e.id)).toEqual([editB]);
    expect(clipHoldsKeptEdits(shot.clip, shot.clip_edits ?? [])).toBe(true);
    expect(shot.clip?.composed_from).toEqual({
      base_asset_id: "base-clip",
      edit_ids: [editB]
    });
  });

  it("reports attached: false and recoverable raw_asset_id when stopped while provider runs (F5)", async () => {
    const context = ctx();
    const added = await invoke(context, { action: "add", comment: "fix cup" });
    const editId = added["edit_id"] as string;

    context.runProviderPrediction.mockImplementationOnce(async () => {
      await invoke(context, { action: "stop", edit_id: editId });
      return answer;
    });

    const result = await invoke(context, { action: "run", edit_id: editId });
    expect(result).toMatchObject({
      ok: false,
      attached: false,
      status: "stopped",
      raw_asset_id: expect.any(String)
    });
    expect(stored.get(result["raw_asset_id"] as string)).toBeDefined();
    expect((await owner()).clip_edits?.[0]).toMatchObject({
      status: "failed",
      failure_reason: "Stopped."
    });
  });

  it("restores base clip when discarding a ready edit that is kept concurrently (F7)", async () => {
    const context = ctx();
    const first = await ran(context);

    const origUpdate = Storyboard.updateFieldsIfUnchanged.bind(Storyboard);
    let intercepted = false;
    const spy = vi
      .spyOn(Storyboard, "updateFieldsIfUnchanged")
      .mockImplementation(async (id, expected, fields, meta) => {
        if (!intercepted) {
          intercepted = true;
          spy.mockImplementation(origUpdate);
          await invoke(context, { action: "keep", edit_id: first.editId });
        }
        return origUpdate(id, expected, fields, meta);
      });

    const discarded = await invoke(context, {
      action: "discard",
      edit_id: first.editId
    });
    expect(discarded).toMatchObject({ ok: true });
    const shot = await owner();
    expect(shot.clip_edits).toEqual([]);
    expect(shot.clip?.asset_id).toBe("base-clip");
    expect(clipHoldsKeptEdits(shot.clip, shot.clip_edits ?? [])).toBe(true);
  });

  it("verifies result attachment after reload in fitAndLand (F5)", async () => {
    const context = ctx();
    const added = await invoke(context, { action: "add", comment: "fix cup" });
    const editId = added["edit_id"] as string;

    // After landed write commits, remove the edit before the post-landing reload.
    const origUpdate = Storyboard.updateFieldsIfUnchanged.bind(Storyboard);
    const spy = vi
      .spyOn(Storyboard, "updateFieldsIfUnchanged")
      .mockImplementation(async (id, expected, fields, meta) => {
        const saved = await origUpdate(id, expected, fields, meta);
        if (saved && fields.document) {
          const doc = JSON.parse(fields.document) as { shots: Shot[] };
          const landedEdit = doc.shots[0]?.clip_edits?.find(
            (e) => e.id === editId
          );
          if (landedEdit?.status === "ready" && landedEdit.result_asset_id) {
            spy.mockImplementation(origUpdate);
            await mutateOwner((shot) => {
              shot.clip_edits = [];
            });
          }
        }
        return saved;
      });

    const result = await invoke(context, { action: "run", edit_id: editId });
    expect(result).toMatchObject({
      ok: false,
      attached: false,
      status: "discarded",
      raw_asset_id: expect.any(String),
      result_asset_id: expect.any(String)
    });
    expect(stored.get(result["result_asset_id"] as string)).toBeDefined();
  });

  it("documents minimum-duration slice expansion and exposes submitted_range before and after generation (F12)", async () => {
    expect(editStoryboardClipRangeSpec.description).not.toContain(
      "sends only that range"
    );
    expect(editStoryboardClipRangeSpec.description).toMatch(
      /minimum.*duration/i
    );

    const context = ctx(undefined, [5, 10]);
    context.runProviderPrediction.mockResolvedValue(answer5s);

    const added = await invoke(context, {
      action: "add",
      start_seconds: 2,
      end_seconds: 3,
      comment: "remove cup"
    });
    const editId = added["edit_id"] as string;
    expect(added).toMatchObject({
      ok: true,
      start_seconds: 2,
      end_seconds: 3,
      submitted_range: {
        start_seconds: 0,
        end_seconds: 5,
        expanded: true
      }
    });

    const listed = (await invoke(context, { action: "list" })) as {
      edits: Array<{ edit_id: string; submitted_range?: unknown }>;
    };
    expect(
      listed.edits.find((e) => e.edit_id === editId)?.submitted_range
    ).toEqual({
      start_seconds: 0,
      end_seconds: 5,
      expanded: true
    });

    const ranResult = await invoke(context, { action: "run", edit_id: editId });
    expect(ranResult).toMatchObject({
      ok: true,
      attached: true,
      status: "ready",
      submitted_range: {
        start_seconds: 0,
        end_seconds: 5,
        expanded: true
      }
    });
    const request = context.runProviderPrediction.mock.calls[0]?.[0] as {
      params: { video: Uint8Array };
    };
    expect(await probeDurationSec(request.params.video)).toBeCloseTo(5, 1);
  });

  it("preserves covers from the base clip version on composed scene clips (O-BE-12)", async () => {
    const covers = [
      { shot_id: "owner", start_seconds: 0, end_seconds: 3 },
      { shot_id: "covered", start_seconds: 3, end_seconds: 6 }
    ];
    await mutateOwner((shot) => {
      shot.clip = {
        type: "video",
        asset_id: "base-clip",
        duration: 6,
        covers
      };
      shot.clip_versions = [shot.clip];
    });
    const context = ctx();
    const { editId } = await ran(context);

    const kept = await invoke(context, { action: "keep", edit_id: editId });
    expect(kept).toMatchObject({ ok: true });
    const updated = await owner();
    expect(updated.clip?.asset_id).not.toBe("base-clip");
    expect(updated.clip?.covers).toEqual(covers);
  });

  it("releases rendering state via fail() when a pre-submission write or reload fails (O-BE-11)", async () => {
    const context = ctx();
    const added = await invoke(context, { action: "add", comment: "fix cup" });
    const editId = added["edit_id"] as string;

    // Make the preflight board reload fail once right before provider submission.
    const origFindById = Storyboard.findById.bind(Storyboard);
    let sawSourceWrite = false;
    let failedPreflight = false;
    const origUpdate = Storyboard.updateFieldsIfUnchanged.bind(Storyboard);
    vi.spyOn(Storyboard, "updateFieldsIfUnchanged").mockImplementation(
      async (id, expected, fields, meta) => {
        const saved = await origUpdate(id, expected, fields, meta);
        if (saved && fields.document) {
          const doc = JSON.parse(fields.document) as { shots: Shot[] };
          const targetEdit = doc.shots[0]?.clip_edits?.find(
            (e) => e.id === editId
          );
          if (targetEdit?.run?.source_asset_id) {
            sawSourceWrite = true;
          }
        }
        return saved;
      }
    );
    vi.spyOn(Storyboard, "findById").mockImplementation(async (id) => {
      if (sawSourceWrite && !failedPreflight) {
        failedPreflight = true;
        return null;
      }
      return origFindById(id);
    });

    const result = await invoke(context, { action: "run", edit_id: editId });
    expect(failedPreflight).toBe(true);
    expect(result["error"]).toBeDefined();
    expect(context.runProviderPrediction).not.toHaveBeenCalled();
    expect((await owner()).clip_edits?.[0]).toMatchObject({
      status: "failed"
    });
  });
});
