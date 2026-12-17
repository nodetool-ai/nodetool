import { beforeEach, describe, expect, it, vi } from "vitest";
import { initTestDb, TimelineSequence } from "@nodetool-ai/models";
import { DirectInferenceHandler } from "../src/session/inference.js";
import type { DirectMediaGenerationRequest } from "../src/session/inference.js";
import { FakeClientSession } from "./fake-client-session.js";

const guard = vi.hoisted(() => vi.fn());
vi.mock("@nodetool-ai/models", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@nodetool-ai/models")>()),
  assertStoryboardClipGenerationAllowed: guard
}));

const STOP = "guard reached";

function handler(): DirectInferenceHandler {
  return new DirectInferenceHandler(
    new FakeClientSession({
      userId: "user",
      resolveProvider: async () => {
        throw new Error("provider resolved");
      }
    }),
    {
      defaults: { provider: "fal_ai", model: "m" },
      currentRequestSeq: () => 1,
      registerAbort: () => () => {}
    }
  );
}

const request = (
  overrides: Partial<DirectMediaGenerationRequest>
): DirectMediaGenerationRequest => ({
  mode: "image",
  provider: "fal_ai",
  model: "m",
  prompt: "a fox",
  ...overrides
});

async function saveSequence(clips: unknown[]): Promise<TimelineSequence> {
  const sequence = new TimelineSequence({
    user_id: "user",
    project_id: "default",
    name: "seq",
    document: JSON.stringify({ tracks: [], markers: [], clips })
  });
  await sequence.save();
  return sequence;
}

describe("timeline generation guard", () => {
  beforeEach(() => {
    initTestDb();
    guard.mockReset();
    guard.mockRejectedValue(new Error(STOP));
  });

  it.each([
    ["image", {}, "text_to_image"],
    ["image_edit", {}, "image_to_image"],
    ["inpaint", {}, "image_to_image"],
    ["upscale", {}, "image_to_image"],
    ["outpaint", {}, "image_to_image"],
    ["video", { capability: "reference_to_video", referenceImages: [{ asset_id: "unrelated" }] }, "reference_to_video"],
    ["video", { sourceAssetId: "src" }, "image_to_video"],
    ["video", {}, "text_to_video"],
    ["video_edit", {}, "video_to_video"],
    ["video_extend", {}, "video_to_video"]
  ])("maps %s %j to capability %s", async (mode, extra, capability) => {
    const sequence = await saveSequence([
      { id: "clip", currentAssetId: "asset", storyboardBoardId: "board" }
    ]);
    await expect(
      handler().runDirectMediaGeneration(
        request({
          mode: mode as DirectMediaGenerationRequest["mode"],
          ...extra,
          timelineContext: { sequenceId: sequence.id, targetClipId: "clip" }
        })
      )
    ).rejects.toThrow(STOP);
    expect(guard).toHaveBeenCalledTimes(1);
    expect(guard.mock.calls[0][3]).toBe(capability);
  });

  it("checks the source, target and every clip holding a referenced asset", async () => {
    const sequence = await saveSequence([
      { id: "source", currentAssetId: "src", storyboardBoardId: "b1" },
      { id: "target", currentAssetId: "dst", storyboardBoardId: "b2" },
      { id: "ref", currentAssetId: "ref-asset", storyboardBoardId: "b3" },
      { id: "plain", currentAssetId: "plain-asset" }
    ]);
    guard.mockResolvedValue(undefined);
    await handler()
      .runDirectMediaGeneration(
        request({
          mode: "image_edit",
          sourceAssetId: "src",
          referenceImages: [{ asset_id: "ref-asset" }, { asset_id: "plain-asset" }],
          timelineContext: {
            sequenceId: sequence.id,
            sourceClipId: "source",
            targetClipId: "target"
          }
        })
      )
      .catch(() => undefined);
    expect(guard.mock.calls.map((call) => call[2].id)).toEqual([
      "source",
      "target",
      "ref"
    ]);
  });

  it("rejects an ambiguous clip prefix", async () => {
    const sequence = await saveSequence([
      { id: "abc123abc12300000000000000000001", currentAssetId: "src" },
      { id: "abc123abc12300000000000000000002", currentAssetId: "src" }
    ]);
    await expect(
      handler().runDirectMediaGeneration(
        request({
          mode: "image_edit",
          sourceAssetId: "src",
          timelineContext: {
            sequenceId: sequence.id,
            sourceClipId: "abc123abc123"
          }
        })
      )
    ).rejects.toThrow("Timeline generation clip prefix is ambiguous.");
  });

  it("rejects a Timeline context whose sequence cannot be found", async () => {
    await expect(
      handler().runDirectMediaGeneration(
        request({
          timelineContext: { sequenceId: "f".repeat(32), targetClipId: "x" }
        })
      )
    ).rejects.toThrow("not found uniquely in the caller's project");
  });

  it("ignores an unresolved sourceContext sequence", async () => {
    await expect(
      handler().runDirectMediaGeneration(
        request({
          mode: "video_edit",
          sourceAssetId: "src",
          sourceContext: {
            sequenceId: "f".repeat(32),
            clipId: "c",
            sourceAssetId: "src",
            sourceStartMs: 0,
            sourceEndMs: 1000,
            timelineStartMs: 0,
            timelineDurationMs: 1000,
            speedMultiplier: 1
          }
        })
      )
    ).rejects.not.toThrow(/Timeline generation/);
  });
});
