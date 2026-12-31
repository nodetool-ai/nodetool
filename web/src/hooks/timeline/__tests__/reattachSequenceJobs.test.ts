/**
 * @jest-environment jsdom
 *
 * PRD § 8.7 criterion 6: clips that land after the tab was closed appear on
 * reopen. The subscription died with the tab, so what makes that work is the
 * persisted request id and the re-subscribe this test drives.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";

type Handler = (msg: unknown) => void;
const handlers = new Map<string, Handler>();
const sendMock = jest.fn(async () => {});
const subscribeMock = jest.fn((id: string, handler: Handler) => {
  handlers.set(id, handler);
  return () => handlers.delete(id);
});
jest.mock("../../../lib/websocket/GlobalWebSocketManager", () => ({
  globalWebSocketManager: {
    ensureConnection: jest.fn(async () => {}),
    send: sendMock,
    subscribe: (id: string, handler: Handler) => subscribeMock(id, handler),
    setResumeJobIdProvider: jest.fn()
  }
}));

const lookupMock = jest.fn(async (_ids: readonly string[]) => new Map());
jest.mock("../../../lib/websocket/lookupGenerations", () => ({
  __esModule: true,
  isSettled: (status: string) => status !== "running",
  lookupGenerations: (ids: readonly string[]) => lookupMock(ids)
}));

import { __resetGenerationWatchesForTests } from "../../../lib/websocket/generationWatch";
import { createTimelineStore } from "../../../editor_host/timeline/TimelineStore";
import { compileProductionCandidates } from "@nodetool-ai/timeline";
import {
  useDirectGenPendingStore,
  type PendingProductionRequest
} from "../../../editor_host/timeline/hooks/directGenPending";
import {
  __resetDirectGenJobsForTests,
  reattachSequenceJobs
} from "../../../editor_host/timeline/useTimelineDirectGenJob";

const seedSequence = () => {
  const store = createTimelineStore();
  store.getState().loadSequence({
    id: "seq-1",
    projectId: "p1",
    name: "Cut",
    fps: 30,
    width: 1920,
    height: 1080,
    durationMs: 4000,
    tracks: [
      {
        id: "t1",
        name: "Video",
        type: "video",
        index: 0,
        visible: true,
        locked: false
      }
    ],
    clips: [
      {
        id: "c1",
        trackId: "t1",
        name: "Beat 1",
        startMs: 0,
        durationMs: 4000,
        mediaType: "video",
        sourceType: "generated",
        bindingKind: "text-to-video",
        prompt: "the kerb",
        provider: "nodetool",
        model: "nodetool/kling-turbo",
        status: "generating",
        locked: false,
        versions: []
      }
    ],
    markers: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z"
  });
  return store;
};

beforeEach(() => {
  handlers.clear();
  sendMock.mockClear();
  subscribeMock.mockClear();
  // Default: no row to read, which is the pre-lookup behaviour — every entry
  // falls through to a subscription.
  lookupMock.mockReset();
  lookupMock.mockResolvedValue(new Map());
  useDirectGenPendingStore.setState({
    pending: {},
    durationSamples: {},
    productionSettlements: {}
  });
});

afterEach(() => {
  // Both registries outlive a store. Test cases deliberately reuse request IDs.
  __resetDirectGenJobsForTests();
  __resetGenerationWatchesForTests();
});

const productionRequests = (): PendingProductionRequest[] =>
  compileProductionCandidates({
    batchId: "batch-1",
    destinationId: "c1",
    destinationKind: "timeline_clip",
    operation: "initial_generation",
    prompt: "the reviewed product shot",
    requirement: {
      schema_version: 1,
      speech_mode: "none",
      requested_take_count: 3
    },
    routeSupport: {
      referenceToVideo: true,
      audioDrivenPerformance: false
    }
  }).map((candidate) => ({
    ...candidate,
    attemptId: candidate.identity.requestId
  }));

describe("reattachSequenceJobs (criterion 6)", () => {
  it("re-subscribes to a request that was in flight when the tab closed", async () => {
    const store = seedSequence();
    useDirectGenPendingStore.getState().remember("seq-1", {
      clipId: "c1",
      requestId: "req-1",
      startedAt: Date.now() - 1000,
      bucket: "text-to-video:nodetool/kling-turbo"
    });

    await reattachSequenceJobs(store, "seq-1");

    expect(subscribeMock).toHaveBeenCalledTimes(1);
    handlers.get("req-1")?.({
      type: "rpc_response",
      request_id: "req-1",
      result: { asset_ids: ["asset-9"] }
    });

    const clip = store.getState().clips[0];
    expect(clip.status).toBe("generated");
    expect(clip.currentAssetId).toBe("asset-9");
  });

  // The reply lands minutes after the send, and the creator may have opened
  // another sequence by then. Settling against whatever is open now would leave
  // this sequence's entry in the pending list forever; reattachment would later
  // restore it, put the clip back to `generating` and subscribe to a request
  // that has already answered — a clip stuck rendering over a paid render that
  // was thrown away.
  it("settles the sequence the request was sent for, not the one now open", async () => {
    const store = seedSequence();
    useDirectGenPendingStore.getState().remember("seq-1", {
      clipId: "c1",
      requestId: "req-1",
      startedAt: Date.now() - 1000,
      bucket: "text-to-video:nodetool/kling-turbo"
    });

    await reattachSequenceJobs(store, "seq-1");

    // The creator moves to another sequence while the render is out.
    store.getState().loadSequence({
      id: "seq-2",
      projectId: "p1",
      name: "Another cut",
      fps: 30,
      width: 1920,
      height: 1080,
      durationMs: 0,
      tracks: [],
      clips: [],
      markers: [],
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z"
    });

    handlers.get("req-1")?.({
      type: "rpc_response",
      request_id: "req-1",
      result: { asset_ids: ["asset-9"] }
    });

    // seq-1's entry is gone, so reopening it cannot resurrect a dead request.
    expect(
      useDirectGenPendingStore.getState().pending["seq-1"] ?? []
    ).toHaveLength(0);
  });

  it("files how long the request took, so a later batch can say (D14)", async () => {
    const store = seedSequence();
    useDirectGenPendingStore.getState().remember("seq-1", {
      clipId: "c1",
      requestId: "req-1",
      startedAt: Date.now() - 20_000,
      bucket: "text-to-video:nodetool/kling-turbo"
    });
    await reattachSequenceJobs(store, "seq-1");
    handlers.get("req-1")?.({
      type: "rpc_response",
      request_id: "req-1",
      result: { asset_ids: ["asset-9"] }
    });

    const samples =
      useDirectGenPendingStore.getState().durationSamples[
        "text-to-video:nodetool/kling-turbo"
      ];
    expect(samples).toHaveLength(1);
    expect(samples[0]).toBeGreaterThanOrEqual(20_000);
  });

  it("files nothing when the request came back refused", async () => {
    const store = seedSequence();
    useDirectGenPendingStore.getState().remember("seq-1", {
      clipId: "c1",
      requestId: "req-1",
      startedAt: Date.now() - 20_000,
      bucket: "text-to-video:nodetool/kling-turbo"
    });
    await reattachSequenceJobs(store, "seq-1");
    handlers.get("req-1")?.({
      type: "rpc_response",
      request_id: "req-1",
      error: { message: "provider refused" }
    });

    expect(store.getState().clips[0].status).toBe("failed");
    expect(useDirectGenPendingStore.getState().durationSamples).toEqual({});
  });

  it("drops an entry for a clip the sequence no longer has", async () => {
    const store = seedSequence();
    useDirectGenPendingStore.getState().remember("seq-1", {
      clipId: "gone",
      requestId: "req-2",
      startedAt: Date.now(),
      bucket: "text-to-video:m"
    });
    await reattachSequenceJobs(store, "seq-1");
    expect(subscribeMock).not.toHaveBeenCalled();
    expect(
      useDirectGenPendingStore.getState().pending["seq-1"]
    ).toBeUndefined();
  });

  it("drops an entry too old to ever be answered", async () => {
    const store = seedSequence();
    useDirectGenPendingStore.setState({
      pending: {
        "seq-1": [
          {
            clipId: "c1",
            requestId: "req-old",
            startedAt: Date.now() - 60 * 60 * 1000,
            bucket: "text-to-video:m"
          }
        ]
      },
      durationSamples: {}
    });
    await reattachSequenceJobs(store, "seq-1");
    expect(subscribeMock).not.toHaveBeenCalled();
  });
});

describe("production candidate recovery", () => {
  it("lands partial results by assigned variation number without activating them", async () => {
    const store = seedSequence();
    store.getState().patchClip("c1", {
      status: "generated",
      currentAssetId: "asset-accepted"
    });
    const candidates = productionRequests();
    for (const production of [candidates[2], candidates[0]]) {
      if (!production) throw new Error("Expected compiled production take.");
      useDirectGenPendingStore.getState().remember("seq-1", {
        clipId: "c1",
        requestId: production.attemptId,
        startedAt: Date.now() - 1_000,
        bucket: "text-to-video:nodetool/kling-turbo",
        production
      });
    }
    const third = candidates[2];
    const first = candidates[0];
    if (!third || !first)
      throw new Error("Expected compiled production takes.");
    lookupMock.mockResolvedValue(
      new Map([
        [
          third.attemptId,
          {
            requestId: third.attemptId,
            generationId: "gen-3",
            status: "completed",
            assetIds: ["asset-3"],
            error: null
          }
        ],
        [
          first.attemptId,
          {
            requestId: first.attemptId,
            generationId: "gen-1",
            status: "completed",
            assetIds: ["asset-1"],
            error: null
          }
        ]
      ])
    );

    await reattachSequenceJobs(store, "seq-1");

    const clip = store
      .getState()
      .clips.find((candidate) => candidate.id === "c1");
    expect(clip?.currentAssetId).toBe("asset-accepted");
    expect(clip?.versions?.map((version) => version.variationIndex)).toEqual([
      1, 3
    ]);
    expect(
      Object.values(
        useDirectGenPendingStore.getState().productionSettlements
      ).map((settlement) => settlement.status)
    ).toEqual(["completed", "completed"]);
  });

  it("retains a completion for its local sequence and recovers it only there", async () => {
    const destination = seedSequence();
    const production = productionRequests()[0];
    if (!production) throw new Error("Expected a compiled production take.");
    useDirectGenPendingStore.getState().remember("seq-1", {
      clipId: "c1",
      requestId: production.attemptId,
      startedAt: Date.now() - 1_000,
      bucket: "text-to-video:nodetool/kling-turbo",
      production
    });
    await reattachSequenceJobs(destination, "seq-1");
    destination.getState().loadSequence({
      id: "seq-2",
      projectId: "p1",
      name: "Other cut",
      fps: 30,
      width: 1920,
      height: 1080,
      durationMs: 0,
      tracks: [],
      clips: [],
      markers: [],
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z"
    });
    handlers.get(production.attemptId)?.({
      type: "rpc_response",
      request_id: production.attemptId,
      result: { asset_ids: ["asset-local"] }
    });

    expect(destination.getState().clips).toEqual([]);
    expect(
      useDirectGenPendingStore.getState().productionSettlements[
        production.attemptId
      ]?.sequenceId
    ).toBe("seq-1");

    const reopened = seedSequence();
    await reattachSequenceJobs(reopened, "seq-1");
    const clip = reopened
      .getState()
      .clips.find((candidate) => candidate.id === "c1");
    expect(clip?.currentAssetId).toBeUndefined();
    expect(clip?.versions?.[0]?.assetId).toBe("asset-local");
  });
});

/**
 * Recovery across a browser reload, which re-subscribing alone cannot do.
 *
 * A `generate_media` reply is an `rpc_response` with no `job_id` and no
 * `thread_id`, so the server writes it to the socket that asked and drops it
 * if that socket has gone. The reply for a render that finished while the
 * browser was shut was therefore already delivered to nobody — subscribing to
 * its request id afterwards can never produce it. The generation row outlives
 * the socket, so the entry is looked up against it first.
 */
describe("reattach recovers a render its socket never delivered", () => {
  const settled = (
    requestId: string,
    over: Partial<{
      status: string;
      assetIds: string[];
      error: string | null;
    }> = {}
  ) =>
    new Map([
      [
        requestId,
        {
          requestId,
          generationId: "gen-1",
          status: "completed",
          assetIds: ["asset-9"],
          error: null,
          ...over
        }
      ]
    ]);

  const rememberOne = () => {
    useDirectGenPendingStore.getState().remember("seq-1", {
      clipId: "c1",
      requestId: "req-1",
      startedAt: Date.now() - 1000,
      bucket: "text-to-video:nodetool/kling-turbo"
    });
  };

  it("rechecks a live request only for its owner and retains the original subscription while running", async () => {
    const owner = seedSequence();
    const sibling = seedSequence();
    rememberOne();
    await reattachSequenceJobs(owner, "seq-1");
    const handler = handlers.get("req-1");
    await reattachSequenceJobs(sibling, "seq-1");
    expect(lookupMock).toHaveBeenCalledTimes(1);
    await reattachSequenceJobs(owner, "seq-1");
    expect(lookupMock).toHaveBeenCalledTimes(2);
    expect(subscribeMock).toHaveBeenCalledTimes(1);
    expect(handlers.get("req-1")).toBe(handler);
  });

  it("ignores a row that arrives after the live reply settled the request", async () => {
    const store = seedSequence();
    rememberOne();
    await reattachSequenceJobs(store, "seq-1");
    lookupMock.mockImplementationOnce(async () => {
      handlers.get("req-1")?.({
        type: "rpc_response", request_id: "req-1", result: { asset_ids: ["asset-live"] }
      });
      return settled("req-1");
    });
    await reattachSequenceJobs(store, "seq-1");
    expect(store.getState().clips[0]).toMatchObject({
      currentAssetId: "asset-live", versions: [{ assetId: "asset-live" }]
    });
    expect(handlers.has("req-1")).toBe(false);
  });

  it("settles once when overlapping restores read the same completed row", async () => {
    const store = seedSequence();
    rememberOne();
    lookupMock.mockResolvedValue(settled("req-1"));
    await Promise.all([
      reattachSequenceJobs(store, "seq-1"),
      reattachSequenceJobs(store, "seq-1")
    ]);
    expect(store.getState().clips[0].versions).toHaveLength(1);
    expect(
      useDirectGenPendingStore.getState().durationSamples["text-to-video:nodetool/kling-turbo"]
    ).toHaveLength(1);
    expect(subscribeMock).not.toHaveBeenCalled();
    expect(sendMock).not.toHaveBeenCalled();
  });

  it("lands the asset from the row, without subscribing at all", async () => {
    const store = seedSequence();
    rememberOne();
    lookupMock.mockResolvedValue(settled("req-1"));

    await reattachSequenceJobs(store, "seq-1");

    const clip = store.getState().clips.find((c) => c.id === "c1");
    expect(clip?.currentAssetId).toBe("asset-9");
    expect(clip?.status).toBe("generated");
    // The reply is already gone; a subscription for it would wait forever.
    expect(subscribeMock).not.toHaveBeenCalled();
    // And the entry is settled, so reopening cannot restore a dead request.
    expect(
      useDirectGenPendingStore.getState().pending["seq-1"] ?? []
    ).toHaveLength(0);
  });

  it("fails the clip when the row says the render failed", async () => {
    const store = seedSequence();
    rememberOne();
    lookupMock.mockResolvedValue(
      settled("req-1", {
        status: "failed",
        assetIds: [],
        error: "provider refused"
      })
    );

    await reattachSequenceJobs(store, "seq-1");

    expect(store.getState().clips.find((c) => c.id === "c1")?.status).toBe(
      "failed"
    );
    expect(subscribeMock).not.toHaveBeenCalled();
  });

  // The case the old version of this test got wrong. It fired the handler by
  // hand, which proved the subscription was installed and nothing else — after
  // a reload no frame can arrive on it at all, because the reply went to a
  // socket that no longer exists. So this one never touches `handlers`: the
  // only way the clip can settle is the row being read.
  it("settles from the row when no reply can ever arrive on the socket", async () => {
    jest.useFakeTimers();
    try {
      const store = seedSequence();
      rememberOne();
      lookupMock.mockResolvedValue(
        settled("req-1", { status: "running", assetIds: [] })
      );

      await reattachSequenceJobs(store, "seq-1");
      expect(store.getState().clips.find((c) => c.id === "c1")?.status).toBe(
        "generating"
      );

      // The render finishes server-side. Its reply is written to the dead
      // socket and dropped; the row is the only record of it.
      lookupMock.mockResolvedValue(settled("req-1"));
      await jest.advanceTimersByTimeAsync(5_000);

      const clip = store.getState().clips.find((c) => c.id === "c1");
      expect(clip?.currentAssetId).toBe("asset-9");
      expect(clip?.status).toBe("generated");
      expect(
        useDirectGenPendingStore.getState().pending["seq-1"] ?? []
      ).toHaveLength(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it("fails the clip when the row never settles inside its window", async () => {
    jest.useFakeTimers();
    try {
      const store = seedSequence();
      rememberOne();
      lookupMock.mockResolvedValue(
        settled("req-1", { status: "running", assetIds: [] })
      );

      await reattachSequenceJobs(store, "seq-1");
      // Past the entry's 30-minute window with the row still running.
      await jest.advanceTimersByTimeAsync(31 * 60 * 1000);

      expect(store.getState().clips.find((c) => c.id === "c1")?.status).toBe(
        "failed"
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it("still lets a live socket's reply settle first, without waiting to poll", async () => {
    const store = seedSequence();
    rememberOne();
    lookupMock.mockResolvedValue(
      settled("req-1", { status: "running", assetIds: [] })
    );

    await reattachSequenceJobs(store, "seq-1");
    expect(subscribeMock).toHaveBeenCalledWith("req-1", expect.any(Function));

    // The board was closed and reopened in one page session: same socket, so
    // the reply does arrive, and it must not wait on a poll interval.
    handlers.get("req-1")?.({
      type: "rpc_response",
      request_id: "req-1",
      result: { asset_ids: ["asset-late"] }
    });
    expect(
      store.getState().clips.find((c) => c.id === "c1")?.currentAssetId
    ).toBe("asset-late");
  });

  it("only asks about the entries whose clips the sequence still has", async () => {
    const store = seedSequence();
    rememberOne();
    useDirectGenPendingStore.getState().remember("seq-1", {
      clipId: "gone",
      requestId: "req-gone",
      startedAt: Date.now() - 1000,
      bucket: "text-to-video:nodetool/kling-turbo"
    });

    await reattachSequenceJobs(store, "seq-1");

    expect(lookupMock).toHaveBeenCalledWith(["req-1"]);
  });
});

/**
 * Landing from the row must also close any subscription still open for that
 * clip. Reopening a sequence inside one page session leaves the earlier
 * subscription live, and a second settle appends the same version twice — a
 * duplicate take the creator did not make.
 */
describe("landing from the row closes the live subscription", () => {
  it("does not append a second version when the reply arrives afterwards", async () => {
    const store = seedSequence();
    useDirectGenPendingStore.getState().remember("seq-1", {
      clipId: "c1",
      requestId: "req-1",
      startedAt: Date.now() - 1000,
      bucket: "text-to-video:nodetool/kling-turbo"
    });

    // First open: the row says running, so a subscription is made.
    await reattachSequenceJobs(store, "seq-1");
    expect(subscribeMock).toHaveBeenCalledTimes(1);
    const lateReply = handlers.get("req-1");
    if (!lateReply) {
      throw new Error("Missing callback for the live request");
    }

    // Second open, and by now the row has settled.
    useDirectGenPendingStore.getState().remember("seq-1", {
      clipId: "c1",
      requestId: "req-1",
      startedAt: Date.now() - 1000,
      bucket: "text-to-video:nodetool/kling-turbo"
    });
    lookupMock.mockResolvedValue(
      new Map([
        [
          "req-1",
          {
            requestId: "req-1",
            generationId: "gen-1",
            status: "completed",
            assetIds: ["asset-9"],
            error: null
          }
        ]
      ])
    );
    await reattachSequenceJobs(store, "seq-1");

    const afterLanding = store.getState().clips.find((c) => c.id === "c1");
    expect(afterLanding?.versions).toHaveLength(1);
    expect(handlers.has("req-1")).toBe(false);

    // The first subscription's reply arrives late. It must land nothing.
    lateReply({
      type: "rpc_response",
      request_id: "req-1",
      result: { asset_ids: ["asset-9"] }
    });

    expect(
      store.getState().clips.find((c) => c.id === "c1")?.versions
    ).toHaveLength(1);
  });
});
