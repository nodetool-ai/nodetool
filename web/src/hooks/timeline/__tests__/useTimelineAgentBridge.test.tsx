import {
  FIXTURES,
  HOST_OP_FIXTURES,
  directState,
  directContext
} from "@nodetool-ai/timeline/testing";
import { applyTimelineOp } from "@nodetool-ai/timeline/ops";
import {
  FrontendToolRegistry,
  type FrontendToolState
} from "../../../lib/tools/frontendTools";
import "../../../lib/tools/builtin/timeline";
import {
  applyTimelineTrackOp,
  type TimelineOpState
} from "@nodetool-ai/timeline/ops";
/**
 * @jest-environment jsdom
 */
import { renderHook } from "@testing-library/react";
import {
  createMediaEditRequest,
  DEFAULT_MODEL3D_STYLE,
  makeClip
} from "@nodetool-ai/timeline";
import type { MidiInstrument, TimelineClip } from "@nodetool-ai/timeline";
import {
  createTimelineStore,
  timelineTemporalOf,
  type TimelineStoreApi
} from "../../../editor_host/timeline/TimelineStore";
import {
  createTimelineUIStore,
  type TimelineUIStoreApi
} from "../../../editor_host/timeline/TimelineUIStore";
import {
  createTimelinePlaybackStore,
  type TimelinePlaybackStoreApi
} from "../../../editor_host/timeline/TimelinePlaybackStore";
import { getTimelineAgentHandler } from "../../../editor_host/timeline/timelineAgentBridge";
import { useTimelineAgentBridge } from "../../../editor_host/timeline/useTimelineAgentBridge";
import { useLastModelStore } from "../../../stores/lastModelStore";
import { DEFAULT_TIMELINE_INSTRUMENT } from "@nodetool-ai/timeline-editor/stores";
/** The waveform of a voice, when the voice is the built-in synth. */
const waveformOf = (instrument: MidiInstrument | undefined) =>
  instrument?.type === "subtractive" ? instrument.waveform : undefined;
let mockDoc: TimelineStoreApi;
let mockUi: TimelineUIStoreApi;
let mockPlayback: TimelinePlaybackStoreApi;
const mockStartEdit = jest.fn();
const mockAssetGet = jest.fn();
const mockDecodeAssetAudio = jest.fn();
jest.mock("../../../editor_host/timeline/hooks/useDetectClipBeats", () => ({
  ...jest.requireActual("../../../editor_host/timeline/hooks/useDetectClipBeats"),
  decodeAssetAudio: (assetId: string) => mockDecodeAssetAudio(assetId)
}));
// The hook reads its three stores off the surrounding editor's contexts; a test
// hands it standalone instances instead of mounting a whole TimelineEditor.
jest.mock("../../../editor_host/timeline/TimelineStore", () => ({
  ...jest.requireActual("../../../editor_host/timeline/TimelineStore"),
  useTimelineStoreApi: () => mockDoc
}));
jest.mock("../../../editor_host/timeline/TimelineUIStore", () => ({
  ...jest.requireActual("../../../editor_host/timeline/TimelineUIStore"),
  useTimelineUIStoreApi: () => mockUi
}));
jest.mock("../../../editor_host/timeline/TimelinePlaybackStore", () => ({
  ...jest.requireActual("../../../editor_host/timeline/TimelinePlaybackStore"),
  useTimelinePlaybackStoreApi: () => mockPlayback
}));
jest.mock("../../../editor_host/timeline/useTimelineDirectGenJob", () => ({
  ...jest.requireActual("../../../editor_host/timeline/useTimelineDirectGenJob"),
  useTimelineDirectGenJob: () => ({
    start: jest.fn(),
    startEdit: mockStartEdit
  })
}));
const mockRenderReferenceAsset = jest.fn();
jest.mock("../../../editor_host/timeline/hooks/useBlockoutReference", () => ({
  ...jest.requireActual("../../../editor_host/timeline/hooks/useBlockoutReference"),
  useBlockoutReference: () => ({
    renderReference: jest.fn(),
    ensureReference: jest.fn(),
    renderReferenceAsset: mockRenderReferenceAsset,
    cancel: jest.fn()
  })
}));
const { landMediaEdit } = jest.requireActual<
  typeof import("../../../editor_host/timeline/useTimelineDirectGenJob")
>("../../../editor_host/timeline/useTimelineDirectGenJob");
const SEQ_ID = "seq-1";
const clipById = (id: string): TimelineClip => {
  const clip = mockDoc.getState().clips.find((c) => c.id === id);
  if (!clip) throw new Error(`no clip ${id}`);
  return clip;
};
/** A group holding two clips, plus a loose clip on the same track. */
const seedGroup = (): void => {
  mockDoc.getState().addTrack("video", "Video 1");
  const trackId = mockDoc.getState().tracks[0].id;
  mockDoc.getState().addClip(
    makeClip({
      id: "group-1",
      name: "Group 1",
      trackId,
      mediaType: "group",
      sourceType: "imported",
      startMs: 1000,
      durationMs: 2000
    })
  );
  for (const [index, id] of ["child-a", "child-b"].entries()) {
    mockDoc.getState().addClip(
      makeClip({
        id,
        name: id,
        trackId,
        mediaType: "video",
        sourceType: "imported",
        startMs: 1000 + index * 500,
        durationMs: 500,
        parentId: "group-1"
      })
    );
  }
};
beforeEach(() => {
  mockDoc = createTimelineStore();
  mockDoc.setState({ sequenceId: SEQ_ID });
  mockUi = createTimelineUIStore();
  mockPlayback = createTimelinePlaybackStore();
  mockStartEdit.mockReset();
  mockAssetGet.mockReset().mockResolvedValue({
    id: "asset-1",
    name: "Asset.mp4",
    content_type: "video/mp4",
    duration: 4,
    get_url: "https://example.test/a.mp4"
  });
  useLastModelStore.setState({ byKind: {}, byTask: {} });
});
describe("useTimelineAgentBridge compact track IDs", () => {
  it("resolves a unique track prefix and rejects ambiguous prefixes", async () => {
    mockDoc.getState().addTrack("video", "First");
    const track = mockDoc.getState().tracks[0];
    const id = "a2aee50221dc4c4bb342a137c045e88a";
    mockDoc.setState({ tracks: [{ ...track, id }] });
    renderHook(() => useTimelineAgentBridge(SEQ_ID));
    const handler = getTimelineAgentHandler(SEQ_ID);
    expect(
      (await handler.moveTrack(id.slice(0, 12), { toIndex: 0 }))[0].id
    ).toBe(id);
    mockDoc.setState({
      tracks: [
        { ...track, id },
        {
          ...track,
          id: "a2aee50221dc4c4bb342a137c045e88b",
          name: "Second",
          index: 1
        }
      ]
    });
    await expect(
      handler.moveTrack(id.slice(0, 12), { toIndex: 0 })
    ).rejects.toThrow("matches more than one track");
  });
});
describe("useTimelineAgentBridge AI edit", () => {
  it("keeps a trimmed source active until explicit apply, then undoes once", async () => {
    mockDoc.getState().addTrack("video", "Video 1");
    const trackId = mockDoc.getState().tracks[0].id;
    const original = makeClip({
      id: "clip-edit",
      name: "Station",
      trackId,
      mediaType: "video",
      sourceType: "imported",
      startMs: 1200,
      durationMs: 4000,
      currentAssetId: "asset-original",
      activeTakeId: "take-original",
      inPointMs: 40000,
      outPointMs: 44000,
      versions: [
        {
          id: "take-original",
          createdAt: "2026-01-01T00:00:00.000Z",
          jobId: "original-job",
          assetId: "asset-original",
          workflowUpdatedAt: "2026-01-01T00:00:00.000Z",
          dependencyHash: "",
          paramOverridesSnapshot: {},
          durationMs: 4000,
          status: "success"
        }
      ]
    });
    mockDoc.getState().addClip(original);
    mockStartEdit.mockResolvedValue("generation-edit");
    renderHook(() => useTimelineAgentBridge(SEQ_ID));
    const handler = getTimelineAgentHandler(SEQ_ID);
    const submitted = await handler.generativelyEditClip({
      clipId: original.id,
      instruction: "Make this station deserted at night",
      provider: "fal",
      model: "video-edit-model"
    });
    expect(mockStartEdit).toHaveBeenCalledWith({
      clipId: original.id,
      instruction: "Make this station deserted at night",
      provider: "fal",
      model: "video-edit-model"
    });
    expect(submitted).toMatchObject({
      generationId: "generation-edit",
      activeTakeId: "take-original",
      candidate: { id: "generation-edit", status: "pending" }
    });
    expect(clipById(original.id).currentAssetId).toBe("asset-original");
    // The production landing path rejects a stale destination. This store is
    // assembled directly for the bridge test, so give it the same sequence id
    // the mounted editor registered under before settling the request.
    mockDoc.setState({ sequenceId: SEQ_ID });
    // Settle through the production edit landing path. Directly patching a
    // take here would let this selfcheck pass without exercising candidate
    // creation, destination validation, or its inactive state.
    landMediaEdit(
      mockDoc,
      original.id,
      "generation-edit",
      SEQ_ID,
      createMediaEditRequest({
        sourceContext: {
          sequenceId: SEQ_ID,
          clipId: original.id,
          sourceAssetId: "asset-original",
          sourceStartMs: 40000,
          sourceEndMs: 44000,
          timelineStartMs: 1200,
          timelineDurationMs: 4000,
          speedMultiplier: 1
        },
        instruction: "Make this station deserted at night",
        provider: "fal",
        model: "video-edit-model"
      }),
      { assetIds: ["asset-edited"], errored: false }
    );
    timelineTemporalOf(mockDoc).clear();
    const inactiveCandidate = clipById(original.id).versions?.find(
      (take) => take.id === "generation-edit"
    );
    expect(inactiveCandidate).toMatchObject({
      assetId: "asset-edited",
      status: "success",
      mediaEdit: {
        requestId: "generation-edit",
        sourceContext: { sourceStartMs: 40000, sourceEndMs: 44000 }
      }
    });
    expect(clipById(original.id).activeTakeId).toBe("take-original");
    handler.applyTake(original.id, "generation-edit");
    expect(clipById(original.id)).toMatchObject({
      currentAssetId: "asset-edited",
      activeTakeId: "generation-edit",
      inPointMs: 0,
      outPointMs: 4000
    });
    expect(timelineTemporalOf(mockDoc).pastStates).toHaveLength(1);
    timelineTemporalOf(mockDoc).undo();
    expect(clipById(original.id)).toEqual({
      ...original,
      versions: expect.any(Array)
    });
    expect(clipById(original.id).currentAssetId).toBe("asset-original");
    expect(clipById(original.id).inPointMs).toBe(40000);
    expect(clipById(original.id).outPointMs).toBe(44000);
  });
  it("uses the remembered video-to-video pair instead of a clip's text-to-video model", async () => {
    mockDoc.getState().addTrack("video", "Video 1");
    const trackId = mockDoc.getState().tracks[0].id;
    const clip = makeClip({
      id: "clip-text-to-video",
      name: "Generated station",
      trackId,
      mediaType: "video",
      sourceType: "generated",
      bindingKind: "text-to-video",
      startMs: 0,
      durationMs: 4000,
      currentAssetId: "asset-text-to-video",
      provider: "fal",
      model: "text-to-video-only"
    });
    mockDoc.getState().addClip(clip);
    useLastModelStore.getState().remember("video", {
      provider: "fal",
      model: "text-to-video-only"
    });
    useLastModelStore.getState().rememberForTask("video", "video_to_video", {
      provider: "fal",
      model: "video-edit-model"
    });
    mockStartEdit.mockResolvedValue("generation-edit");
    renderHook(() => useTimelineAgentBridge(SEQ_ID));
    await getTimelineAgentHandler(SEQ_ID).generativelyEditClip({
      clipId: clip.id,
      instruction: "Make it nighttime"
    });
    expect(mockStartEdit).toHaveBeenCalledWith({
      clipId: clip.id,
      instruction: "Make it nighttime",
      provider: "fal",
      model: "video-edit-model"
    });
  });
});
describe("useTimelineAgentBridge 12-character ids on id-only tools (F41)", () => {
  it("resolves a marker by its 12-character prefix and rejects an ambiguous one", async () => {
    const first = "bb11cc22dd33ee44ff5566778899aabb";
    mockDoc.setState({
      markers: [{ id: first, timeMs: 1000, label: "Hook" }]
    });
    renderHook(() => useTimelineAgentBridge(SEQ_ID));
    const handler = getTimelineAgentHandler(SEQ_ID);
    mockDoc.setState({
      markers: [
        { id: first, timeMs: 1000, label: "Hook" },
        { id: "bb11cc22dd33ee44ff5566778899aabc", timeMs: 2000, label: "Two" }
      ]
    });
    await expect(handler.deleteMarker(first.slice(0, 12))).rejects.toThrow(
      "matches more than one marker"
    );
    mockDoc.setState({
      markers: [{ id: first, timeMs: 1000, label: "Hook" }]
    });
    expect((await handler.deleteMarker(first.slice(0, 12))).id).toBe(first);
  });
  it("starts an AI edit from a 12-character clip id, with the full id", async () => {
    mockDoc.getState().addTrack("video", "Video 1");
    const trackId = mockDoc.getState().tracks[0].id;
    const fullId = "fac9a239f3434aeea8215b680013f047";
    mockDoc.getState().addClip(
      makeClip({
        id: fullId,
        name: "Station",
        trackId,
        mediaType: "video",
        sourceType: "imported",
        startMs: 0,
        durationMs: 4000,
        currentAssetId: "asset-original"
      })
    );
    mockStartEdit.mockResolvedValue("generation-edit");
    renderHook(() => useTimelineAgentBridge(SEQ_ID));
    await getTimelineAgentHandler(SEQ_ID).generativelyEditClip({
      clipId: fullId.slice(0, 12),
      instruction: "Make it nighttime",
      provider: "fal",
      model: "video-edit-model"
    });
    expect(mockStartEdit).toHaveBeenCalledWith(
      expect.objectContaining({ clipId: fullId })
    );
  });
  it("rejects an ambiguous clip prefix on an AI edit", async () => {
    mockDoc.getState().addTrack("video", "Video 1");
    const trackId = mockDoc.getState().tracks[0].id;
    for (const id of [
      "fac9a239f3434aeea8215b680013f047",
      "fac9a239f3434aeea8215b680013f048"
    ]) {
      mockDoc.getState().addClip(
        makeClip({
          id,
          name: id,
          trackId,
          mediaType: "video",
          sourceType: "imported",
          startMs: 0,
          durationMs: 1000
        })
      );
    }
    renderHook(() => useTimelineAgentBridge(SEQ_ID));
    await expect(
      getTimelineAgentHandler(SEQ_ID).generativelyEditClip({
        clipId: "fac9a239f343",
        instruction: "x",
        provider: "fal",
        model: "m"
      })
    ).rejects.toThrow("matches more than one clip");
  });
});
describe("useTimelineAgentBridge group-aware edits", () => {
  it("moves a group's children with it", async () => {
    seedGroup();
    renderHook(() => useTimelineAgentBridge(SEQ_ID));
    await getTimelineAgentHandler(SEQ_ID).moveClip("group-1", {
      startMs: 3000
    });
    // The group moved by +2000ms, so everything it holds did too. Writing
    // startMs straight onto the group left the children behind.
    expect(clipById("group-1").startMs).toBe(3000);
    expect(clipById("child-a").startMs).toBe(3000);
    expect(clipById("child-b").startMs).toBe(3500);
  });
  it("trims a group's children inside the shorter window", async () => {
    seedGroup();
    renderHook(() => useTimelineAgentBridge(SEQ_ID));
    await getTimelineAgentHandler(SEQ_ID).trimClip("group-1", {
      durationMs: 1200
    });
    expect(clipById("group-1").durationMs).toBe(1200);
    // child-b ran 1500–2000; the group now ends at 2200, so it stays inside.
    const childB = clipById("child-b");
    expect(childB.startMs + childB.durationMs).toBeLessThanOrEqual(
      clipById("group-1").startMs + clipById("group-1").durationMs
    );
  });
  it("moves a lone clip to an absolute start", async () => {
    mockDoc.getState().addTrack("video", "Video 1");
    const trackId = mockDoc.getState().tracks[0].id;
    mockDoc.getState().addClip(
      makeClip({
        id: "solo",
        name: "Solo",
        trackId,
        mediaType: "video",
        sourceType: "imported",
        startMs: 200,
        durationMs: 800
      })
    );
    renderHook(() => useTimelineAgentBridge(SEQ_ID));
    const node = await getTimelineAgentHandler(SEQ_ID).moveClip("solo", {
      startMs: 4000
    });
    expect(node.startMs).toBe(4000);
    expect(clipById("solo").durationMs).toBe(800);
  });
});
describe("useTimelineAgentBridge setTimeRemap", () => {
  const seedClip = (): void => {
    mockDoc.getState().addTrack("video", "Video 1");
    const trackId = mockDoc.getState().tracks[0].id;
    mockDoc.getState().addClip(
      makeClip({
        id: "clip-1",
        name: "Clip 1",
        trackId,
        mediaType: "video",
        sourceType: "imported",
        startMs: 0,
        durationMs: 2000
      })
    );
  };
  it("stores a curve and clears it with null", async () => {
    seedClip();
    renderHook(() => useTimelineAgentBridge(SEQ_ID));
    const handler = getTimelineAgentHandler(SEQ_ID);
    await handler.setTimeRemap("clip-1", {
      keyframes: [
        { t: 0, sourceMs: 0 },
        { t: 0.5, sourceMs: 200, easing: "easeInOut" },
        { t: 1, sourceMs: 2000 }
      ]
    });
    expect(clipById("clip-1").timeRemap?.keyframes).toHaveLength(3);
    await handler.setTimeRemap("clip-1", null);
    expect(clipById("clip-1").timeRemap).toBeUndefined();
  });
  it("refuses a curve that does not span the clip", async () => {
    seedClip();
    renderHook(() => useTimelineAgentBridge(SEQ_ID));
    await expect(
      getTimelineAgentHandler(SEQ_ID).setTimeRemap("clip-1", {
        keyframes: [
          { t: 0.3, sourceMs: 0 },
          { t: 1, sourceMs: 2000 }
        ]
      })
    ).rejects.toThrow(/must span the clip/);
    expect(clipById("clip-1").timeRemap).toBeUndefined();
  });
});
// The frame extractor and the asset lookup are the two things a frame grab
// touches outside the store; both are stubbed so the test is about which
// times the bridge asks for.
jest.mock("@nodetool-ai/timeline-editor/tracks", () => ({
  ...jest.requireActual("@nodetool-ai/timeline-editor/tracks"),
  extractVideoFrames: jest.fn(
    async (_url: string, timesSec: number[], width: number) =>
      timesSec.map((time) => ({
        time,
        width,
        height: width,
        dataUrl: "data:image/jpeg;base64,"
      }))
  )
}));
jest.mock("../../../stores/AssetStore", () => {
  const getState = () => ({
    get: (id: string) => mockAssetGet(id),
    createAsset: jest.fn()
  });
  // The bridge reads the store both ways: `getState()` for a one-off lookup,
  // and as a selector hook from `useModel3DBake`.
  const useAssetStore = <T,>(selector?: (s: unknown) => T): unknown =>
    selector ? selector(getState()) : getState();
  useAssetStore.getState = getState;
  return { useAssetStore };
});
describe("useTimelineAgentBridge getClipFrames", () => {
  /** A clip whose media starts a long way into the cut, as an assembly lays it. */
  const seedLateClip = (id = "shot-4"): void => {
    mockDoc.getState().addTrack("video", "Shots");
    const trackId = mockDoc.getState().tracks[0].id;
    mockDoc.getState().addClip(
      makeClip({
        id,
        name: "Shot 4",
        trackId,
        mediaType: "video",
        sourceType: "imported",
        status: "generated",
        currentAssetId: "asset-1",
        startMs: 15552,
        durationMs: 5184
      })
    );
  };
  it("reads clip-relative times on a clip that does not start at zero", async () => {
    seedLateClip();
    renderHook(() => useTimelineAgentBridge(SEQ_ID));
    // "200ms into this clip" is what a caller inspecting one clip means. It
    // used to be refused outright: `Frame time 200ms is outside clip "Shot 4"`.
    const result = await getTimelineAgentHandler(SEQ_ID).getClipFrames(
      "shot-4",
      { timesMs: [200, 1800] }
    );
    expect(result.frames.map((f) => f.timelineTimeMs)).toEqual([15752, 17352]);
    expect(result.frames.map((f) => f.sourceTimeMs)).toEqual([200, 1800]);
  });
  it("still reads a timeline time inside the clip as a timeline time", async () => {
    seedLateClip();
    renderHook(() => useTimelineAgentBridge(SEQ_ID));
    const result = await getTimelineAgentHandler(SEQ_ID).getClipFrames(
      "shot-4",
      { timesMs: [15752, 20400] }
    );
    expect(result.frames.map((f) => f.timelineTimeMs)).toEqual([15752, 20400]);
    expect(result.frames.map((f) => f.sourceTimeMs)).toEqual([200, 4848]);
  });
  it("accepts the compact clip id returned to the agent", async () => {
    const fullId = "fac9a239f3434aeea8215b680013f047";
    seedLateClip(fullId);
    renderHook(() => useTimelineAgentBridge(SEQ_ID));
    const result = await getTimelineAgentHandler(SEQ_ID).getClipFrames(
      fullId.slice(0, 12),
      { timesMs: [200] }
    );
    expect(result.clip.id).toBe(fullId);
    expect(result.frames[0].clipId).toBe(fullId);
  });
  it("names both accepted ranges when a time fits neither", async () => {
    seedLateClip();
    renderHook(() => useTimelineAgentBridge(SEQ_ID));
    await expect(
      getTimelineAgentHandler(SEQ_ID).getClipFrames("shot-4", {
        timesMs: [90000]
      })
    ).rejects.toThrow(/15552–20736ms.*0–5184ms/s);
  });
  it("rejects an ambiguous compact clip id", async () => {
    seedLateClip("fac9a239f3434aeea8215b680013f047");
    seedLateClip("fac9a239f3434aeea8215b680013f048");
    renderHook(() => useTimelineAgentBridge(SEQ_ID));
    await expect(
      getTimelineAgentHandler(SEQ_ID).getClipFrames("fac9a239f343", {
        timesMs: [200]
      })
    ).rejects.toThrow("matches more than one clip");
  });
});
describe("useTimelineAgentBridge midi", () => {
  /** One midi track with one two-note clip, addressed by name. */
  const seedMidi = async (): Promise<string> => {
    mockDoc.getState().addTrack("midi", "Bass");
    const trackId = mockDoc.getState().tracks[0].id;
    renderHook(() => useTimelineAgentBridge(SEQ_ID));
    return (
      await getTimelineAgentHandler(SEQ_ID).addMidiClip({
        trackId,
        startMs: 1000,
        durationMs: 2000,
        name: "Riff",
        notes: [
          { pitch: 60, startTick: 0, durationTick: 480 },
          { pitch: 64, startTick: 480, durationTick: 480 }
        ]
      })
    ).id;
  };
  it("places a midi clip and reports its note count", async () => {
    const clipId = await seedMidi();
    const clip = getTimelineAgentHandler(SEQ_ID)
      .getSnapshot()
      .clips.find((c) => c.id === clipId);
    expect(clip?.mediaType).toBe("midi");
    expect(clip?.noteCount).toBe(2);
  });
  it("creates a midi track when the caller names none", async () => {
    renderHook(() => useTimelineAgentBridge(SEQ_ID));
    const clip = await getTimelineAgentHandler(SEQ_ID).addMidiClip({
      durationMs: 2000,
      notes: [{ pitch: 60, startTick: 0, durationTick: 480 }]
    });
    const track = mockDoc.getState().tracks.find((t) => t.id === clip.trackId);
    expect(track?.type).toBe("midi");
    // Placed after the (empty) track's content, which is the top.
    expect(clip.startMs).toBe(0);
  });
  it("refuses a midi clip on a track that is not midi", async () => {
    mockDoc.getState().addTrack("video", "Video 1");
    renderHook(() => useTimelineAgentBridge(SEQ_ID));
    await expect(
      getTimelineAgentHandler(SEQ_ID).addMidiClip({
        trackId: "Video 1",
        startMs: 0,
        durationMs: 1000
      })
    ).rejects.toThrow(/midi track/i);
  });
  it("shows the chord chart of a chord track, as headless get_state does", () => {
    mockDoc.getState().addTrack("chord", "Chords");
    const trackId = mockDoc.getState().tracks[0].id;
    mockDoc.setState({
      tracks: mockDoc.getState().tracks.map((t) =>
        t.id === trackId
          ? {
              ...t,
              chords: [
                { id: "c1", startTick: 0, durationTick: 3840, root: 0, quality: "maj", inversion: 0 }
              ]
            }
          : t
      )
    } as never);
    renderHook(() => useTimelineAgentBridge(SEQ_ID));
    const node = getTimelineAgentHandler(SEQ_ID).getSnapshot().tracks[0];
    expect(node.chordCount).toBe(1);
    expect(node.chordChart).toBeDefined();
    expect(node.signature).toBe("4/4");
  });
  it("reports the resolved tempo even when the document stores none", async () => {
    await seedMidi();
    expect(getTimelineAgentHandler(SEQ_ID).getSnapshot().tempo).toEqual({
      bpm: 120,
      offsetMs: 0,
      timeSignature: { beatsPerBar: 4, beatUnit: 4 }
    });
  });
  it("replaces a clip's whole note list", async () => {
    const clipId = await seedMidi();
    const node = await getTimelineAgentHandler(SEQ_ID).setNotes(clipId, [
      { pitch: 55, startTick: 0, durationTick: 960 }
    ]);
    expect(node.noteCount).toBe(1);
    expect(clipById(clipId).notes?.[0].pitch).toBe(55);
  });
  it("refuses a note the document cannot store", async () => {
    const clipId = await seedMidi();
    await expect(
      getTimelineAgentHandler(SEQ_ID).setNotes(clipId, [
        { pitch: 200, startTick: 0, durationTick: 480 }
      ])
    ).rejects.toThrow(/pitch/);
    expect(clipById(clipId).notes).toHaveLength(2);
  });
  it("rescales the midi clips on a tempo change and answers with the document", async () => {
    const clipId = await seedMidi();
    const snapshot = await getTimelineAgentHandler(SEQ_ID).setTempo({
      bpm: 60,
      offsetMs: 0,
      timeSignature: { beatsPerBar: 4, beatUnit: 4 }
    });
    expect(snapshot.tempo.bpm).toBe(60);
    const clip = snapshot.clips.find((c) => c.id === clipId)!;
    expect(clip.startMs).toBe(2000);
    expect(clip.durationMs).toBe(4000);
  });
  it("writes the master bus, the key, the crossfade, automation and controllers through the shared ops", async () => {
    const clipId = await seedMidi();
    mockDoc.setState({ music: {} });
    const handler = getTimelineAgentHandler(SEQ_ID);
    const trackId = clipById(clipId).trackId;
    await handler.applyOp({ op: "set_track", track: "master", volumeDb: -4 } as never);
    await handler.applyOp({
      op: "set_tempo",
      bpm: 120,
      key: { tonic: "D", mode: "minor" },
      auto_crossfade_ms: 30
    } as never);
    await handler.applyOp({
      op: "set_track",
      track: trackId,
      automationMode: "write",
      automation: [
        { target: { kind: "mixer", param: "pan" }, points: [{ timeMs: 0, value: 0.5 }] }
      ]
    } as never);
    await handler.applyOp({
      op: "set_notes",
      clip: clipId,
      controllers: [{ kind: "cc", cc: 1, points: [{ tick: 0, value: 50 }] }]
    } as never);
    const state = mockDoc.getState();
    expect(state.master?.volumeDb).toBe(-4);
    expect(state.tempo?.key).toEqual({ tonic: "D", mode: "minor" });
    expect(state.music?.autoCrossfadeMs).toBe(30);
    const track = state.tracks.find((t) => t.id === trackId)!;
    expect(track.automationMode).toBe("write");
    expect(track.automation).toHaveLength(1);
    expect(clipById(clipId).controllers).toHaveLength(1);
    const snapshot = handler.getSnapshot();
    expect(snapshot.master?.volumeDb).toBe(-4);
    expect(snapshot.tracks.find((t) => t.id === trackId)?.automationLaneCount).toBe(1);
  });
  it("sets a midi track's instrument and reports it in the snapshot", async () => {
    await seedMidi();
    const track = await getTimelineAgentHandler(SEQ_ID).setTrackInstrument(
      "Bass",
      {
        type: "subtractive",
        waveform: "square",
        attackMs: 1,
        decayMs: 50,
        sustain: 0.5,
        releaseMs: 100,
        cutoffHz: 2000,
        resonance: 1,
        gainDb: -3
      }
    );
    expect(waveformOf(track.instrument)).toBe("square");
    expect(
      waveformOf(
        getTimelineAgentHandler(SEQ_ID).getSnapshot().tracks[0].instrument
      )
    ).toBe("square");
  });
  it("names the preset a track's voice matches, and drops it once edited", async () => {
    await seedMidi();
    const handler = getTimelineAgentHandler(SEQ_ID);
    expect(handler.getSnapshot().tracks[0].presetId).toBe("wt1-prime-lead");
    await handler.setTrackInstrument("Bass", {
      type: "subtractive",
      waveform: "saw",
      attackMs: 5,
      decayMs: 120,
      sustain: 0.7,
      releaseMs: 150,
      cutoffHz: 1234,
      resonance: 0.7,
      gainDb: -6
    });
    expect(handler.getSnapshot().tracks[0].presetId).toBeUndefined();
  });
  it("transposes, quantizes and scales a clip's notes", async () => {
    const clipId = await seedMidi();
    const handler = getTimelineAgentHandler(SEQ_ID);
    const notes = () =>
      mockDoc.getState().clips.find((c) => c.id === clipId)!.notes!;
    await handler.transposeClip("Riff", -12);
    expect(notes().map((n) => n.pitch)).toEqual([48, 52]);
    await handler.setNotes("Riff", [
      { pitch: 48, startTick: 20, durationTick: 200 }
    ]);
    await handler.quantizeClip("Riff", { division: "1/8" });
    expect(notes()[0].startTick).toBe(0);
    await handler.scaleClipVelocity("Riff", 0.5);
    expect(notes()[0].velocity).toBe(50);
  });
  it("refuses a note edit on a clip that carries no notes", async () => {
    await seedMidi();
    mockDoc.getState().addTrack("video", "V1");
    const videoTrackId = mockDoc.getState().tracks[1].id;
    mockDoc.getState().addClip(
      makeClip({
        id: "shot-1",
        trackId: videoTrackId,
        name: "Shot",
        mediaType: "video",
        sourceType: "imported",
        startMs: 0,
        durationMs: 1000
      })
    );
    await expect(
      getTimelineAgentHandler(SEQ_ID).transposeClip("shot-1", 1)
    ).rejects.toThrow(/only a midi clip/i);
  });
  it("refuses an instrument on a track that is not midi", async () => {
    mockDoc.getState().addTrack("audio", "VO");
    renderHook(() => useTimelineAgentBridge(SEQ_ID));
    await expect(
      getTimelineAgentHandler(SEQ_ID).setTrackInstrument("VO", {
        type: "subtractive",
        waveform: "sine",
        attackMs: 1,
        decayMs: 50,
        sustain: 0.5,
        releaseMs: 100,
        cutoffHz: 2000,
        resonance: 1,
        gainDb: -3
      })
    ).rejects.toThrow(/midi track/i);
  });
});
describe("shared track document operations", () => {
  const snapshot = (): TimelineOpState => {
    const store = mockDoc.getState();
    return structuredClone({
      fps: store.fps,
      width: store.width,
      height: store.height,
      tracks: store.tracks,
      clips: store.clips,
      markers: store.markers,
      mediaTracks: store.mediaTracks,
      tempo: store.tempo,
      playheadMs: mockPlayback.getState().currentTimeMs,
      selectedClipIds: [...mockUi.getState().selectedClipIds]
    });
  };
  it.each(["track ID", "track name"])(
    "matches pure document semantics for move/delete using %s",
    async (kind) => {
      seedGroup();
      mockDoc.getState().addTrack("overlay", "Surviving children");
      const [first, second] = mockDoc.getState().tracks;
      mockDoc.getState().patchClip("child-b", { trackId: second.id });
      mockDoc.setState({
        clips: mockDoc.getState().clips.map((clip) =>
          clip.id === "child-b"
            ? {
                ...clip,
                sourceType: "generated",
                bindingKind: "text-to-audio",
                startMs: 5000
              }
            : clip
        )
      });
      mockUi.getState().setSelection(["group-1", "child-b"]);
      renderHook(() => useTimelineAgentBridge(SEQ_ID));
      const handler = getTimelineAgentHandler(SEQ_ID);
      const target = kind === "track ID" ? first.id : first.name.toUpperCase();
      const before = snapshot();
      const moved = applyTimelineTrackOp(
        before,
        { op: "move_track", target, after: second.name },
        { newId: () => "unused" }
      );
      const returned = await handler.moveTrack(target, { after: second.name });
      expect(snapshot()).toEqual(moved.state);
      expect(returned.map((track) => track.id)).toEqual(
        moved.state.tracks.map((track) => track.id)
      );
      const beforeDelete = snapshot();
      const deleted = applyTimelineTrackOp(
        beforeDelete,
        { op: "delete_track", target, deleteClips: true },
        { newId: () => "unused" }
      );
      const result = await handler.deleteTrack(target, true);
      expect(snapshot()).toEqual(deleted.state);
      expect(result.deletedClipIds).toEqual(deleted.result.deletedClipIds);
      expect(clipById("child-b").parentId).toBeUndefined();
      expect([...mockUi.getState().selectedClipIds]).toEqual(["child-b"]);
      expect(mockDoc.getState().tracks[0].index).toBe(0);
      timelineTemporalOf(mockDoc).undo();
      expect(mockDoc.getState().clips).toEqual(beforeDelete.clips);
      expect(mockDoc.getState().tracks).toEqual(beforeDelete.tracks);
    }
  );
  it("rejects populated track deletion and invalid moves without a write or undo entry", async () => {
    seedGroup();
    renderHook(() => useTimelineAgentBridge(SEQ_ID));
    const handler = getTimelineAgentHandler(SEQ_ID);
    const before = snapshot();
    const history = timelineTemporalOf(mockDoc).pastStates.length;
    await expect(
      handler.deleteTrack(before.tracks[0].id, false)
    ).rejects.toThrow("still holds");
    await expect(
      handler.moveTrack(before.tracks[0].id, { before: "absent" })
    ).rejects.toThrow();
    await expect(handler.moveTrack(before.tracks[0].id, {})).rejects.toThrow();
    expect(snapshot()).toEqual(before);
    expect(timelineTemporalOf(mockDoc).pastStates.length).toBe(history);
  });
  it.each(["video", "midi"] as const)(
    "adds %s with shared defaults, stable returned ID and one undo entry",
    async (type) => {
      renderHook(() => useTimelineAgentBridge(SEQ_ID));
      const before = snapshot();
      const history = timelineTemporalOf(mockDoc).pastStates.length;
      const returned = await getTimelineAgentHandler(SEQ_ID).addTrack(
        type,
        "Authored"
      );
      const outcome = applyTimelineTrackOp(
        before,
        { op: "add_track", type, name: "Authored" },
        {
          newId: () => returned.id,
          defaultMidiInstrument: mockDoc.getState().tracks[0].instrument
        }
      );
      expect(snapshot()).toEqual(outcome.state);
      expect(mockDoc.getState().tracks[0].id).toBe(returned.id);
      expect(timelineTemporalOf(mockDoc).pastStates.length).toBe(history + 1);
      expect(before.tracks).toEqual([]);
    }
  );
});

describe("shared timeline fixtures through the web handler", () => {
  for (const fixture of FIXTURES) {
    const label =
      fixture.tool === fixture.op.op
        ? fixture.tool
        : `${fixture.tool} (${fixture.op.op})`;
    it(label, async () => {
      const initial = directState();
      mockDoc.setState({ ...initial, sequenceId: SEQ_ID });
      // The web bridge creates MIDI tracks with the web default instrument.
      const expected = await applyTimelineOp(initial, fixture.op, {
        ...directContext(initial),
        defaultMidiInstrument: DEFAULT_TIMELINE_INSTRUMENT
      });
      expect(expected.error).toBeUndefined();
      const context = directContext(initial);
      renderHook(() => useTimelineAgentBridge(SEQ_ID, context));
      await getTimelineAgentHandler(SEQ_ID).applyOp(fixture.op);
      const state = mockDoc.getState();
      expect(state.tracks).toEqual(expected.state.tracks);
      expect(state.clips).toEqual(expected.state.clips);
      expect(state.markers).toEqual(expected.state.markers);
      expect(state.mediaTracks).toEqual(expected.state.mediaTracks ?? []);
      expect(state.setup).toEqual(expected.state.setup);
      expect(state.tempo).toEqual(expected.state.tempo);
      expect(state.master).toEqual(expected.state.master);
      expect(state.music).toEqual(expected.state.music);
      expect(state.trackFolders).toEqual(expected.state.trackFolders ?? []);
    });
  }
  for (const fixture of HOST_OP_FIXTURES) {
    it(fixture.name, async () => {
      const initial = fixture.initial();
      mockDoc.setState({ ...initial, sequenceId: SEQ_ID });
      const context = { ...directContext(initial), ...fixture.context };
      renderHook(() => useTimelineAgentBridge(SEQ_ID, context));
      const handler = getTimelineAgentHandler(SEQ_ID);
      if (fixture.error) {
        await expect(handler.applyOp(fixture.op)).rejects.toThrow(
          fixture.error
        );
        expect(mockDoc.getState().clips).toEqual(initial.clips);
        return;
      }
      await handler.applyOp(fixture.op);
      for (const track of fixture.tracks ?? []) {
        expect(
          mockDoc.getState().tracks.find((entry) => entry.id === track.id)
        ).toMatchObject(track);
      }
      if (fixture.tempo) {
        expect(mockDoc.getState().tempo).toEqual(fixture.tempo);
      }
      if (fixture.clipCount !== undefined)
        expect(mockDoc.getState().clips).toHaveLength(fixture.clipCount);
      for (const expected of fixture.clips ?? []) {
        const clip = clipById(String(expected.id));
        for (const [key, value] of Object.entries(expected)) {
          if (value === undefined) expect(clip).not.toHaveProperty(key);
          else expect(clip).toMatchObject({ [key]: value });
        }
      }
    });
  }
  it("forwards a non-quarter beat unit through the tool", async () => {
    const initial = directState();
    mockDoc.setState({ ...initial, sequenceId: SEQ_ID });
    renderHook(() => useTimelineAgentBridge(SEQ_ID, directContext(initial)));
    await FrontendToolRegistry.call(
      "ui_timeline_set_tempo",
      { timeline_id: SEQ_ID, bpm: 90, beats_per_bar: 6, beat_unit: 8 },
      "tempo",
      { getState: () => ({}) as FrontendToolState }
    );
    expect(mockDoc.getState().tempo?.timeSignature).toEqual({
      beatsPerBar: 6,
      beatUnit: 8
    });
  });

  it("remembers a binding model for the next generation", async () => {
    const initial = directState();
    initial.clips[2].bindingKind = "text-to-video";
    mockDoc.setState({ ...initial, sequenceId: SEQ_ID });
    renderHook(() => useTimelineAgentBridge(SEQ_ID, directContext(initial)));
    const handler = getTimelineAgentHandler(SEQ_ID);
    await handler.setClipBinding("clip_c", {
      provider: "fal",
      model: "chosen-model"
    });
    const clip = await handler.generateClip({
      kind: "text-to-video",
      prompt: "Next shot",
      autoGenerate: false
    });
    expect(clip.clip).toMatchObject({ provider: "fal", model: "chosen-model" });
  });
  it("setup edits create one undo entry and restore the prior setup", async () => {
    const initial = directState();
    mockDoc.setState({ ...initial, sequenceId: SEQ_ID });
    renderHook(() => useTimelineAgentBridge(SEQ_ID, directContext(initial)));
    timelineTemporalOf(mockDoc).clear();
    await getTimelineAgentHandler(SEQ_ID).applyOp({
      op: "set_setup",
      brief: "Revised"
    });
    expect(timelineTemporalOf(mockDoc).pastStates).toHaveLength(1);
    timelineTemporalOf(mockDoc).undo();
    expect(mockDoc.getState().setup).toEqual(initial.setup);
  });
  it("returns only the split halves when another edit precedes it", async () => {
    const initial = directState();
    mockDoc.setState({ ...initial, sequenceId: SEQ_ID });
    renderHook(() => useTimelineAgentBridge(SEQ_ID, directContext(initial)));
    const handler = getTimelineAgentHandler(SEQ_ID);
    const [added, halves] = await Promise.all([
      handler.addTextClip({ text: "Another" }),
      handler.splitClip("clip_a", 1000)
    ]);
    expect(halves).toHaveLength(2);
    expect(halves.map((clip) => clip.id)).not.toContain(added.id);
  });
  it("returns the renamed clip when the target was a name", async () => {
    const initial = directState();
    mockDoc.setState({ ...initial, sequenceId: SEQ_ID });
    renderHook(() => useTimelineAgentBridge(SEQ_ID, directContext(initial)));
    expect(
      await getTimelineAgentHandler(SEQ_ID).setClipParams("Title", {
        name: "Opening"
      })
    ).toMatchObject({ id: "clip_b", name: "Opening" });
  });

  it("preserves a manual edit made during asset lookup", async () => {
    const initial = directState();
    mockDoc.setState({ ...initial, sequenceId: SEQ_ID });
    renderHook(() => useTimelineAgentBridge(SEQ_ID));
    const delayedAsset = {
      id: "asset-1",
      name: "Delayed.mp4",
      content_type: "video/mp4",
      duration: 2,
      metadata: { thumbnails: ["thumb-1"] }
    };
    let finish!: (asset: typeof delayedAsset) => void;
    let started!: () => void;
    const lookup = new Promise<typeof delayedAsset>((resolve) => {
      finish = resolve;
    });
    const invoked = new Promise<void>((resolve) => {
      started = resolve;
    });
    mockAssetGet.mockImplementation(() => {
      started();
      return lookup;
    });
    const pending = getTimelineAgentHandler(SEQ_ID).addMediaClip({
      asset: "asset-1"
    });
    await invoked;
    mockDoc.setState({
      clips: mockDoc
        .getState()
        .clips.map((clip) =>
          clip.id === "clip_b" ? { ...clip, opacity: 0.4 } : clip
        )
    });
    finish(delayedAsset);
    const added = await pending;
    expect(added.id).toBeDefined();
    expect(clipById("clip_b").opacity).toBe(0.4);
    expect(clipById(added.id).thumbnailAssetId).toBe("thumb-1");
    expect(mockDoc.getState().clips).toHaveLength(initial.clips.length + 1);
    expect(mockAssetGet).toHaveBeenCalledTimes(1);
  });

  it("a compound tool edit records one undo entry and preserves unrelated timing", async () => {
    const initial = directState();
    mockDoc.setState({ ...initial, sequenceId: SEQ_ID });
    const context = directContext(initial);
    renderHook(() => useTimelineAgentBridge(SEQ_ID, context));
    timelineTemporalOf(mockDoc).clear();
    await FrontendToolRegistry.call(
      "ui_timeline_set_clip_params",
      {
        timeline_id: SEQ_ID,
        target: "clip_b",
        startMs: 1500,
        durationMs: 2500,
        opacity: 0.5
      },
      "compound",
      { getState: () => ({}) as FrontendToolState }
    );
    expect(timelineTemporalOf(mockDoc).pastStates).toHaveLength(1);
    expect(clipById("clip_b")).toMatchObject({
      startMs: 1500,
      durationMs: 2500,
      opacity: 0.5
    });
    expect(clipById("clip_a").startMs).toBe(initial.clips[0].startMs);
    timelineTemporalOf(mockDoc).undo();
    expect(mockDoc.getState().clips).toEqual(initial.clips);
  });
});
describe("useTimelineAgentBridge render_model3d_reference", () => {
  const seedModelClip = (): void => {
    mockDoc.getState().addTrack("video", "Video 1");
    const trackId = mockDoc.getState().tracks[0].id;
    mockDoc.getState().addClip(
      makeClip({
        id: "set-1",
        name: "Set",
        trackId,
        mediaType: "model3d",
        sourceType: "imported",
        status: "generated",
        startMs: 0,
        durationMs: 2000,
        currentAssetId: "asset-glb",
        model3dStyle: DEFAULT_MODEL3D_STYLE
      })
    );
    mockDoc.getState().addClip(
      makeClip({
        id: "other",
        name: "Other",
        trackId,
        mediaType: "video",
        sourceType: "imported",
        startMs: 3000,
        durationMs: 1000
      })
    );
  };

  beforeEach(() => {
    mockRenderReferenceAsset.mockReset();
    mockAssetGet.mockResolvedValue({
      id: "asset-glb",
      name: "set.glb",
      content_type: "model/gltf-binary",
      updated_at: "2026-01-01T00:00:00.000Z"
    });
  });

  it("renders once when the document changes during the render", async () => {
    seedModelClip();
    let renders = 0;
    mockRenderReferenceAsset.mockImplementation(async () => {
      renders++;
      // The user edits another clip while the frames render. Bounded, so a
      // bridge that renders per edit fails this test instead of hanging it.
      if (renders <= 2) {
        mockDoc.getState().patchClip("other", { name: `Other ${renders}` });
      }
      return { assetId: `reference-${renders}` };
    });
    renderHook(() => useTimelineAgentBridge(SEQ_ID));
    const result = await getTimelineAgentHandler(SEQ_ID).applyOp({
      op: "render_model3d_reference",
      target: "set-1"
    });

    expect(mockRenderReferenceAsset).toHaveBeenCalledTimes(1);
    expect(result.referenceRendered).toBe(true);
    expect(clipById("set-1").model3dStyle?.reference?.assetId).toBe("reference-1");
    // The user's edit is kept.
    expect(clipById("other").name).toBe("Other 1");
  });

  it("renders again when the set was saved during the render", async () => {
    seedModelClip();
    let renders = 0;
    mockRenderReferenceAsset.mockImplementation(async () => {
      renders++;
      if (renders === 1) {
        mockDoc.getState().patchClip("other", { name: "Edited" });
        mockAssetGet.mockResolvedValue({
          id: "asset-glb",
          name: "set.glb",
          content_type: "model/gltf-binary",
          updated_at: "2026-01-02T00:00:00.000Z"
        });
      }
      return { assetId: `reference-${renders}` };
    });
    renderHook(() => useTimelineAgentBridge(SEQ_ID));
    await getTimelineAgentHandler(SEQ_ID).applyOp({
      op: "render_model3d_reference",
      target: "set-1"
    });

    expect(mockRenderReferenceAsset).toHaveBeenCalledTimes(2);
    expect(clipById("set-1").model3dStyle?.reference).toMatchObject({
      assetId: "reference-2",
      assetRevision: "2026-01-02T00:00:00.000Z"
    });
  });
});

describe("useTimelineAgentBridge target resolution", () => {
  it("refuses a beat id that only shares leading digits with a position", async () => {
    const beats = [
      { id: "3abc0000000000000000000000000000", prompt: "one", duration_ms: 1000 },
      { id: "11111111111111111111111111111111", prompt: "two", duration_ms: 1000 },
      { id: "22222222222222222222222222222222", prompt: "three", duration_ms: 1000 }
    ];
    mockDoc.setState({ setup: { stage: "review", brief: "", beats } });
    renderHook(() => useTimelineAgentBridge(SEQ_ID));
    const handler = getTimelineAgentHandler(SEQ_ID);
    await expect(handler.removeBeat("2f4c1111aaaa")).rejects.toThrow(
      "No beat matches"
    );
    expect(mockDoc.getState().setup?.beats).toHaveLength(3);
    expect((await handler.removeBeat("3abc00000000")).id).toBe(beats[0].id);
    expect(mockDoc.getState().setup?.beats?.map((beat) => beat.id)).toEqual([
      beats[1].id,
      beats[2].id
    ]);
  });

  it("returns the edited clip for a mixed-case selected target", async () => {
    mockDoc.getState().addTrack("overlay", "Titles");
    const trackId = mockDoc.getState().tracks[0].id;
    mockDoc.getState().addClip(
      makeClip({
        id: "title-1",
        name: "Title",
        trackId,
        mediaType: "text",
        sourceType: "imported",
        startMs: 0,
        durationMs: 2000
      })
    );
    mockUi.getState().setSelection(["title-1"]);
    renderHook(() => useTimelineAgentBridge(SEQ_ID));
    const handler = getTimelineAgentHandler(SEQ_ID);
    const trimmed = await handler.trimClip("Selected", { durationMs: 1000 });
    expect(trimmed.id).toBe("title-1");
    expect(clipById("title-1").durationMs).toBe(1000);
  });

  it("does not apply a queued edit to a sequence opened while it waited", async () => {
    mockDoc.getState().addTrack("video", "Video 1");
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const resolveAsset = async (ref: string) => {
      await gate;
      return {
        id: ref,
        name: "Shot.mp4",
        contentType: "video/mp4",
        durationMs: 4000
      };
    };
    const overrides = { resolveAsset };
    renderHook(() => useTimelineAgentBridge(SEQ_ID, overrides));
    const handler = getTimelineAgentHandler(SEQ_ID);
    const pendingEdit = handler.addMediaClip({ asset: "asset-1" });
    mockDoc.setState({ sequenceId: "seq-2", clips: [] });
    release();
    await expect(pendingEdit).rejects.toThrow("open timeline changed");
    expect(mockDoc.getState().clips).toEqual([]);
  });
});

describe("detect_chords on an audio clip through the web handler", () => {
  it("reads the chords of the decoded clip audio", async () => {
    const sampleRate = 22050;
    const hz = (p: number) => 440 * 2 ** ((p - 69) / 12);
    // 120 bpm 4/4: one bar is 2 s. C then G.
    const samples = new Float32Array(4 * sampleRate);
    [[60, 64, 67], [55, 59, 62]].forEach((pitches, bar) => {
      for (let i = 0; i < 2 * sampleRate; i++) {
        const at = bar * 2 * sampleRate + i;
        samples[at] =
          pitches.reduce(
            (a, p) => a + Math.sin((2 * Math.PI * hz(p) * at) / sampleRate),
            0
          ) / 6;
      }
    });
    mockDecodeAssetAudio.mockResolvedValue({ samples, sampleRate });
    mockDoc.getState().addTrack("audio", "Stem");
    const trackId = mockDoc.getState().tracks[0].id;
    mockDoc.getState().addClip(
      makeClip({
        id: "stem",
        name: "Stem",
        trackId,
        mediaType: "audio",
        sourceType: "imported",
        currentAssetId: "asset-1",
        startMs: 0,
        durationMs: 4000
      })
    );
    renderHook(() => useTimelineAgentBridge(SEQ_ID));
    const result = await getTimelineAgentHandler(SEQ_ID).applyOp({
      op: "detect_chords",
      clipIds: ["stem"],
      write: false
    });
    expect(mockDecodeAssetAudio).toHaveBeenCalledWith("asset-1");
    expect(mockDecodeAssetAudio).toHaveBeenCalledTimes(1);
    expect(result.chart).toBe("| C | G |");
  });

  const addStem = () => {
    mockDoc.getState().addTrack("audio", "Stem");
    const trackId = mockDoc.getState().tracks[0].id;
    mockDoc.getState().addClip(
      makeClip({
        id: "stem",
        name: "Stem",
        trackId,
        mediaType: "audio",
        sourceType: "imported",
        currentAssetId: "asset-1",
        startMs: 0,
        durationMs: 4000
      })
    );
  };

  it("does not commit an edit when a silent range wrote nothing", async () => {
    mockDecodeAssetAudio.mockResolvedValue({
      samples: new Float32Array(4 * 22050),
      sampleRate: 22050
    });
    addStem();
    renderHook(() => useTimelineAgentBridge(SEQ_ID));
    const before = mockDoc.getState().clips;
    const result = await getTimelineAgentHandler(SEQ_ID).applyOp({
      op: "detect_chords",
      clipIds: ["stem"]
    });
    expect(result.written).toBe(false);
    expect(mockDoc.getState().clips).toBe(before);
  });

  it("reports an unreadable file with the clip named, and decodes again on a retry", async () => {
    mockDecodeAssetAudio.mockReset();
    mockDecodeAssetAudio.mockRejectedValueOnce(new Error("bad data"));
    addStem();
    renderHook(() => useTimelineAgentBridge(SEQ_ID));
    const handler = getTimelineAgentHandler(SEQ_ID);
    await expect(
      handler.applyOp({ op: "detect_chords", clipIds: ["stem"], write: false })
    ).rejects.toThrow(/Could not read the audio of clip "Stem"/);
    mockDecodeAssetAudio.mockResolvedValueOnce({
      samples: new Float32Array(22050),
      sampleRate: 22050
    });
    const retry = await handler.applyOp({
      op: "detect_chords",
      clipIds: ["stem"],
      write: false
    });
    expect(retry.ok).toBe(true);
    expect(mockDecodeAssetAudio).toHaveBeenCalledTimes(2);
  });
});

describe("useTimelineAgentBridge duplicateClip parity", () => {
  it("returns every copy in `clips` when count is above 1", async () => {
    mockDoc.getState().addTrack("video", "Video 1");
    const trackId = mockDoc.getState().tracks[0].id;
    mockDoc.getState().addClip(
      makeClip({
        id: "src",
        name: "Src",
        trackId,
        mediaType: "video",
        sourceType: "imported",
        startMs: 0,
        durationMs: 500
      })
    );
    renderHook(() => useTimelineAgentBridge(SEQ_ID));
    const result = await getTimelineAgentHandler(SEQ_ID).duplicateClip("src", 0, {
      count: 3
    });
    expect(result.clips).toHaveLength(3);
    expect(result.clips?.[0].id).toBe(result.id);
  });
});
