/**
 * @jest-environment jsdom
 *
 * Pins every parameter each direct-gen binding kind sends over the
 * `generate_media` RPC, so a field added to the wire contract cannot be
 * dropped by the request builder unnoticed.
 */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, renderHook } from "@testing-library/react";

const storyboardQueryMock = jest.fn<(...args: unknown[]) => Promise<unknown>>();
jest.mock("../../../trpc/client", () => ({ trpcClient: { storyboards: { get: { query: (...args: unknown[]) => storyboardQueryMock(...args) } } } }));

const sendMock = jest.fn(async (_frame?: unknown) => {});
jest.mock("../../../lib/websocket/GlobalWebSocketManager", () => ({
  globalWebSocketManager: {
    ensureConnection: jest.fn(async () => {}),
    send: (...args: unknown[]) => sendMock(...(args as [])),
    subscribe: jest.fn(
      (_id: string, _handler: (msg: unknown) => void): (() => void) =>
        () => {}
    ),
    // Import-time side effect of the workflow runner module graph.
    setResumeJobIdProvider: jest.fn()
  }
}));

import { createTimelineInstance } from "../../../editor_host/timeline/TimelineInstance";
import type { TimelineInstance } from "../../../editor_host/timeline/TimelineInstance";
import { TimelineProvider } from "../../../editor_host/timeline/TimelineInstance";
import type { TimelineStoreApi } from "../../../editor_host/timeline/TimelineStore";
const lookupMock = jest.fn(async (_ids: readonly string[]) => new Map());
jest.mock("../../../lib/websocket/lookupGenerations", () => ({
  __esModule: true,
  isSettled: (status: string) => status !== "running",
  lookupGenerations: (ids: readonly string[]) => lookupMock(ids)
}));

import { __resetGenerationWatchesForTests } from "../../../lib/websocket/generationWatch";
import { useTimelineDirectGenJob } from "../../../editor_host/timeline/useTimelineDirectGenJob";
import {
  compileProductionCandidates,
  type CompiledProductionCandidate,
  type TimelineClip
} from "@nodetool-ai/timeline";
import { useDirectGenPendingStore } from "../../../editor_host/timeline/hooks/directGenPending";

let instance: TimelineInstance;
let doc: TimelineStoreApi;

/** A minimal clip of the given direct-gen kind carrying every framing param. */
const addClip = (overrides: Partial<TimelineClip> & { id: string }): void => {
  const trackId = doc.getState().tracks[0]?.id;
  if (!trackId) {
    act(() => doc.getState().addTrack("video", "V"));
  }
  const tid = doc.getState().tracks[0].id;
  act(() =>
    doc.getState().addClip({
      paragraphId: overrides.id,
      name: overrides.id,
      trackId: tid,
      startMs: 0,
      durationMs: 1000,
      mediaType: "video",
      sourceType: "generated",
      status: "draft",
      locked: false,
      versions: [],
      provider: "prov",
      model: "model-1",
      prompt: "a cat on a roof",
      width: 1024,
      height: 576,
      aspectRatio: "16:9",
      resolution: "1080p",
      strength: 0.65,
      numInferenceSteps: 30,
      voice: "alloy",
      ...overrides
    } as TimelineClip)
  );
};

const startClip = async (
  clipId: string,
  production?: CompiledProductionCandidate
): Promise<string | null> => {
  const { result } = renderHook(() => useTimelineDirectGenJob(), {
    wrapper: ({ children }) => (
      <TimelineProvider instance={instance}>{children}</TimelineProvider>
    )
  });
  let requestId: string | null = null;
  await act(async () => {
    requestId = await result.current.start(clipId, production);
  });
  return requestId;
};

const sentData = (): Record<string, unknown> => {
  const frame = sendMock.mock.calls[0][0] as {
    command?: string;
    data?: Record<string, unknown>;
  };
  expect(frame.command).toBe("generate_media");
  return frame.data ?? {};
};

beforeEach(() => {
  sendMock.mockReset();
  sendMock.mockResolvedValue(undefined);
  lookupMock.mockReset();
  lookupMock.mockResolvedValue(new Map());
  __resetGenerationWatchesForTests();
  useDirectGenPendingStore.setState({
    pending: {},
    durationSamples: {},
    productionSettlements: {}
  });
  instance = createTimelineInstance();
  doc = instance.doc;
});

const productionCandidate = (): CompiledProductionCandidate => {
  const candidate = compileProductionCandidates({
    batchId: "batch-1",
    destinationId: "clip-production",
    destinationKind: "timeline_clip",
    operation: "initial_generation",
    prompt: "the referenced product",
    requirement: {
      schema_version: 1,
      speech_mode: "none",
      reference_bindings: [{ kind: "product", asset_id: "asset-reference" }],
      requested_take_count: 1
    },
    routeSupport: {
      referenceToVideo: true,
      audioDrivenPerformance: false
    }
  })[0];
  if (!candidate) throw new Error("Expected a compiled production candidate.");
  return candidate;
};

describe("useTimelineDirectGenJob request payloads", () => {
  it("text-to-image: sends provider, model, prompt and framing", async () => {
    addClip({ id: "clip-t2i", bindingKind: "text-to-image" });
    await startClip("clip-t2i");
    expect(sentData()).toEqual({
      mode: "image",
      provider: "prov",
      model: "model-1",
      prompt: "a cat on a roof",
      width: 1024,
      height: 576,
      strength: 0.65,
      num_inference_steps: 30,
      variations: 1,
      aspect_ratio: "16:9",
      resolution: "1080p"
    });
  });

  it("text-to-video: sends picked images as references and entities as mentions", async () => {
    addClip({
      id: "clip-refs",
      mediaType: "video",
      bindingKind: "text-to-video",
      prompt: "Open on [Image 1].",
      referenceImageIds: ["asset-a", "asset-b"],
      referenceEntityIds: ["entity-mara"]
    });
    await startClip("clip-refs");
    expect(sentData()).toMatchObject({
      mode: "video",
      capability: "reference_to_video",
      reference_images: [
        { type: "image", asset_id: "asset-a" },
        { type: "image", asset_id: "asset-b" }
      ],
      prompt: "Open on [Image 1].\n\nCast: entity://entity-mara."
    });
  });

  it("text-to-video: stays text-to-video with entities alone", async () => {
    addClip({
      id: "clip-cast",
      mediaType: "video",
      bindingKind: "text-to-video",
      referenceEntityIds: ["entity-a", "entity-b"]
    });
    await startClip("clip-cast");
    const data = sentData();
    expect(data.capability).toBeUndefined();
    expect(data.reference_images).toBeUndefined();
    expect(data.prompt).toBe(
      "a cat on a roof\n\nCast: entity://entity-a, entity://entity-b."
    );
  });

  it("rejects a protected imported source before submitting image-to-image", async () => {
    addClip({ id: "protected", mediaType: "image", sourceType: "imported", currentAssetId: "original", storyboardBoardId: "board", storyboardShotId: "shot" });
    addClip({ id: "edit", bindingKind: "image-to-image", sourceClipId: "protected" });
    storyboardQueryMock.mockResolvedValue({ document: { shots: [{ id: "shot", production: { media_strategy: "still_motion_graphics", protected_inputs: [{ id: "product", kind: "product", asset_id: "original", allowed_transformations: [] }] } }] } });
    await expect(startClip("edit")).rejects.toThrow("protected source fidelity");
    expect(sendMock).not.toHaveBeenCalled();
  });

  it("image-to-image: adds the source clip's asset id", async () => {
    addClip({
      id: "clip-src",
      bindingKind: "text-to-image",
      status: "generated",
      currentAssetId: "asset-src"
    });
    addClip({
      id: "clip-i2i",
      bindingKind: "image-to-image",
      sourceClipId: "clip-src"
    });
    await startClip("clip-i2i");
    expect(sentData()).toMatchObject({
      mode: "image_edit",
      source_asset_id: "asset-src",
      prompt: "a cat on a roof",
      strength: 0.65,
      num_inference_steps: 30
    });
  });

  it("image-to-video: sends the source image and a duration covering the clip", async () => {
    doc.setState({ sequenceId: "seq-1" });
    addClip({
      id: "clip-image",
      mediaType: "image",
      sourceType: "imported",
      currentAssetId: "asset-image"
    });
    addClip({
      id: "clip-i2v",
      bindingKind: "image-to-video",
      sourceClipId: "clip-image",
      durationMs: 4200
    });
    await startClip("clip-i2v");
    expect(sentData()).toMatchObject({
      mode: "video",
      source_asset_id: "asset-image",
      timeline_context: expect.objectContaining({
        source_clip_id: "clip-image",
        target_clip_id: "clip-i2v"
      }),
      aspect_ratio: "16:9",
      resolution: "1080p",
      duration: 5
    });
  });

  it("image-to-video: fails without sending when the source image is missing", async () => {
    addClip({
      id: "clip-i2v-orphan",
      bindingKind: "image-to-video",
      sourceClipId: "gone"
    });
    await expect(startClip("clip-i2v-orphan")).resolves.toBeNull();
    expect(sendMock).not.toHaveBeenCalled();
  });

  it("text-to-video: derives whole-second duration from the clip length", async () => {
    addClip({
      id: "clip-t2v",
      bindingKind: "text-to-video",
      durationMs: 3500
    });
    await startClip("clip-t2v");
    expect(sentData()).toEqual({
      mode: "video",
      provider: "prov",
      model: "model-1",
      prompt: "a cat on a roof",
      width: 1024,
      height: 576,
      strength: 0.65,
      num_inference_steps: 30,
      variations: 1,
      aspect_ratio: "16:9",
      resolution: "1080p",
      duration: 4
    });
  });

  it("text-to-audio: sends the voice and omits the framing params", async () => {
    addClip({
      id: "clip-t2a",
      bindingKind: "text-to-audio",
      mediaType: "audio"
    });
    await startClip("clip-t2a");
    expect(sentData()).toEqual({
      mode: "audio",
      provider: "prov",
      model: "model-1",
      prompt: "a cat on a roof",
      // Always sent; unused by the audio branch server-side.
      source_asset_id: undefined,
      width: 1024,
      height: 576,
      strength: 0.65,
      num_inference_steps: 30,
      variations: 1,
      voice: "alloy"
    });
  });

  it("routes the reply through a subscription on the returned request id", async () => {
    addClip({ id: "clip-sub", bindingKind: "text-to-image" });
    const requestId = await startClip("clip-sub");
    expect(requestId).not.toBeNull();
    const frame = sendMock.mock.calls[0][0] as { request_id?: string };
    expect(frame.request_id).toBe(requestId);
  });

  it("sends resolved reference asset ids under the stable production request id", async () => {
    addClip({ id: "clip-production", bindingKind: "text-to-video" });
    const production = productionCandidate();

    const requestId = await startClip("clip-production", production);

    expect(requestId).toBe(production.identity.requestId);
    expect(sentData()).toMatchObject({
      capability: "reference_to_video",
      reference_images: [{ type: "image", asset_id: "asset-reference" }]
    });
  });

  it("retries only a failed candidate with a new attempt id", async () => {
    addClip({ id: "clip-production", bindingKind: "text-to-video" });
    doc.setState({ sequenceId: "seq-1" });
    const production = productionCandidate();
    const pendingProduction = {
      ...production,
      attemptId: production.identity.requestId
    };
    useDirectGenPendingStore.setState({
      productionSettlements: {
        [production.identity.requestId]: {
          requestId: production.identity.requestId,
          sequenceId: "seq-1",
          clipId: "clip-production",
          status: "failed",
          settledAt: Date.now(),
          assetIds: [],
          production: pendingProduction
        }
      }
    });

    const requestId = await startClip("clip-production", production);

    expect(requestId).toBe(`${production.identity.requestId}:retry:2`);
    const frame = sendMock.mock.calls[0][0] as { request_id?: string };
    expect(frame.request_id).toBe(requestId);
    expect(
      useDirectGenPendingStore.getState().pending["seq-1"]?.[0]?.production
        ?.identity.variationIndex
    ).toBe(1);
  });
});

/**
 * A socket that drops and reconnects without a page reload — a network blip.
 *
 * The server session the request went to is gone, so its `rpc_response` is
 * written to a socket that no longer exists, exactly as after a reload. But
 * nothing re-runs reattachment here: the sequence never closed. So the send
 * itself watches the row, and that is what settles the clip.
 */
describe("a live send whose reply is lost to a reconnect", () => {
  it("settles the clip from the row, with nothing arriving on the socket", async () => {
    jest.useFakeTimers();
    try {
      addClip({ id: "c-blip", bindingKind: "text-to-video", prompt: "a fox" });
      // No sequence is loaded here, and none is needed: what is under test is
      // that the clip settles from the row when nothing reaches the socket.
      // The pending-store side of that is covered in
      // `reattachSequenceJobs.test.ts`.
      const requestId = await startClip("c-blip");
      expect(requestId).not.toBeNull();
      expect(doc.getState().clips.find((c) => c.id === "c-blip")?.status).toBe(
        "generating"
      );

      lookupMock.mockResolvedValue(
        new Map([
          [
            requestId as string,
            {
              requestId: requestId as string,
              generationId: "gen-1",
              status: "completed",
              assetIds: ["asset-blip"],
              error: null
            }
          ]
        ])
      );
      await act(async () => {
        await jest.advanceTimersByTimeAsync(5_000);
      });

      const clip = doc.getState().clips.find((c) => c.id === "c-blip");
      expect(clip?.currentAssetId).toBe("asset-blip");
      expect(clip?.status).toBe("generated");
      // activeTakeId must track currentAssetId, or list_takes/delete_take
      // mis-identify which recorded take is actually playing (PR #5774
      // review): the version this landing appended is the active one.
      const activeVersion = clip?.versions?.find(
        (v) => v.assetId === "asset-blip"
      );
      expect(activeVersion).toBeTruthy();
      expect(clip?.activeTakeId).toBe(activeVersion?.id);
    } finally {
      jest.useRealTimers();
    }
  });
});
