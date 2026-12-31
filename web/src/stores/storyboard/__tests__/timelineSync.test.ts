/**
 * Back-sync from a storyboard shot into its assembled timeline, and — with
 * `buildLinkedTimeline` — into a *jointly* assembled one, where every
 * voiceover clip carries both linkage families. Design §2.4 claims both
 * back-sync modules patch that sequence unchanged; these cases hold them to it.
 */

import {
  buildLinkedTimeline,
  makeClip,
  makeTrack
} from "@nodetool-ai/timeline";
import type { TimelineClip } from "@nodetool-ai/timeline";
import type { Shot } from "@nodetool-ai/protocol";
import { useStoryboardStore, type StoryboardBoard } from "../../../editor_host/storyboard/StoryboardStore";
import { syncShotClipToTimeline } from "../../../editor_host/storyboardTimelineSync";
import {
  useScriptStore,
  type ScriptSection,
  type ScriptTake
} from "../../../editor_host/script/ScriptStore";
import { syncLineClipToTimeline } from "../../../editor_host/scriptTimelineSync";
import { trpcClient } from "../../../trpc/client";
import { queryClient } from "../../../queryClient";
import { asMock, stub } from "../../../test-utils/doubles";
import type { Query } from "@tanstack/react-query";

jest.mock("../../../trpc/client", () => ({
  trpcClient: {
    timeline: {
      get: { query: jest.fn() },
      update: { mutate: jest.fn() }
    }
  }
}));

const getQuery = asMock(trpcClient.timeline.get.query);
const updateMutate = asMock(trpcClient.timeline.update.mutate);

/** The clips of the document the first timeline update wrote. */
const writtenClips = (): TimelineClip[] =>
  updateMutate.mock.calls[0][0].document.clips;

const track = makeTrack({ type: "video", name: "Shots", index: 0 });

const shotClip = (overrides: Partial<TimelineClip> = {}): TimelineClip =>
  makeClip({
    trackId: track.id,
    mediaType: "video",
    sourceType: "imported",
    status: "generated",
    storyboardBoardId: "board-1",
    storyboardShotId: "shot-1",
    currentAssetId: "old-clip",
    durationMs: 4000,
    ...overrides
  });

const board = (timelineId: string | null): StoryboardBoard => ({
  id: "board-1",
  screenplay: null,
  shots: [],
  title: "B",
  brief: "",
  style: "",
  entityIds: [],
  aspectRatio: "16:9",
  setupStage: "done",
  genre: "",
  directorModel: null,
  imageModel: null,
  videoModel: null,
  activeShotId: null,
  timelineId,
  updatedAt: 0
});

const seedBoard = (timelineId: string | null): void => {
  const { id: _id, updatedAt: _updatedAt, ...rest } = board(timelineId);
  useStoryboardStore.getState().loadBoard("board-1", rest);
};

beforeEach(() => {
  jest.clearAllMocks();
  getQuery.mockReset();
  updateMutate.mockReset();
  useStoryboardStore.setState({ boards: {}, serverRevisions: {}, history: {} });
  useScriptStore.setState({
    scripts: {},
    serverRevisions: {},
    saveStatus: {},
    voicingLineIds: {}
  });
});

describe("syncShotClipToTimeline", () => {
  it("patches only the shot's source clips, not its finished layers (S2)", async () => {
    seedBoard("tl-1");
    getQuery.mockResolvedValue({
      id: "tl-1",
      updatedAt: "rev-1",
      tracks: [track],
      clips: [
        shotClip({ id: "legacy" }),
        shotClip({ id: "source", storyboardElementId: "$source" }),
        shotClip({
          id: "source-audio",
          mediaType: "audio",
          storyboardElementId: "$source-audio"
        }),
        shotClip({
          id: "headline",
          mediaType: "text",
          currentAssetId: undefined,
          storyboardElementId: "headline"
        }),
        shotClip({
          id: "logo",
          mediaType: "image",
          currentAssetId: "logo-asset",
          storyboardElementId: "logo"
        }),
        shotClip({ id: "still", mediaType: "image", currentAssetId: "still" })
      ],
      markers: []
    });
    updateMutate.mockResolvedValue({});

    expect(await syncShotClipToTimeline("board-1", "shot-1", "new-clip")).toBe(
      true
    );
    const assets = Object.fromEntries(
      writtenClips().map(
        (clip) => [clip.id, clip.currentAssetId]
      )
    );
    expect(assets).toEqual({
      legacy: "new-clip",
      source: "new-clip",
      "source-audio": "new-clip",
      headline: undefined,
      logo: "logo-asset",
      still: "still"
    });
  });

  it("re-reads and reapplies the rendered shot after a revision conflict", async () => {
    seedBoard("tl-1");
    getQuery
      .mockResolvedValueOnce({
        id: "tl-1",
        updatedAt: "rev-1",
        tracks: [track],
        clips: [shotClip()],
        markers: []
      })
      .mockResolvedValueOnce({
        id: "tl-1",
        updatedAt: "rev-2",
        tracks: [track],
        clips: [shotClip({ name: "Renamed by editor" })],
        markers: []
      });
    updateMutate
      .mockRejectedValueOnce({
        data: { apiCode: "ALREADY_EXISTS" },
        message: "revision conflict"
      })
      .mockResolvedValueOnce({});

    expect(await syncShotClipToTimeline("board-1", "shot-1", "new-clip")).toBe(
      true
    );
    expect(updateMutate).toHaveBeenCalledTimes(2);
    expect(updateMutate.mock.calls[1][0].baseUpdatedAt).toBe("rev-2");
    expect(updateMutate.mock.calls[1][0].document.clips[0]).toEqual(
      expect.objectContaining({
        name: "Renamed by editor",
        currentAssetId: "new-clip"
      })
    );
  });

  it("uses the latest selected shot clip when an older selection loses a revision race", async () => {
    seedBoard("tl-1");
    useStoryboardStore
      .getState()
      .upsertShot("board-1", renderedShot("shot-1", 0, []));
    getQuery.mockResolvedValue({
      id: "tl-1",
      updatedAt: "rev-2",
      tracks: [track],
      clips: [shotClip()],
      markers: []
    });
    updateMutate
      .mockImplementationOnce(async () => {
        useStoryboardStore.getState().setShotClip("board-1", "shot-1", {
          type: "video",
          asset_id: "latest-clip"
        });
        throw {
          data: { apiCode: "ALREADY_EXISTS" },
          message: "revision conflict"
        };
      })
      .mockResolvedValueOnce({});

    expect(
      await syncShotClipToTimeline("board-1", "shot-1", "older-clip")
    ).toBe(true);
    expect(updateMutate.mock.calls[1][0].document.clips[0].currentAssetId).toBe(
      "latest-clip"
    );
  });

  it("keeps a covered shot on its owner's clip after a revision race", async () => {
    seedBoard("tl-1");
    useStoryboardStore
      .getState()
      .upsertShot("board-1", renderedShot("shot-1", 0, []));
    useStoryboardStore.getState().upsertShot("board-1", {
      type: "shot",
      id: "shot-2",
      index: 1,
      action: "covered",
      status: "rendered",
      covered_by: { shot_id: "shot-1", start_seconds: 2, end_seconds: 4 }
    });
    useStoryboardStore.getState().setShotClip("board-1", "shot-1", {
      type: "video",
      asset_id: "new-clip"
    });
    getQuery.mockResolvedValue({
      id: "tl-1",
      updatedAt: "rev-2",
      tracks: [track],
      clips: [
        shotClip({
          storyboardShotId: "shot-2",
          inPointMs: 2000,
          outPointMs: 4000,
          startMs: 2000,
          durationMs: 2000
        })
      ],
      markers: []
    });
    updateMutate
      .mockRejectedValueOnce({
        data: { apiCode: "ALREADY_EXISTS" },
        message: "revision conflict"
      })
      .mockResolvedValueOnce({});

    expect(
      await syncShotClipToTimeline("board-1", "shot-2", "new-clip")
    ).toBe(true);
    expect(updateMutate.mock.calls[1][0].document.clips[0]).toEqual(
      expect.objectContaining({
        currentAssetId: "new-clip",
        inPointMs: 2000,
        outPointMs: 4000,
        startMs: 2000,
        durationMs: 2000
      })
    );
  });

  it("no-ops when the board has no linked timeline", async () => {
    seedBoard(null);
    const result = await syncShotClipToTimeline(
      "board-1",
      "shot-1",
      "new-clip"
    );
    expect(result).toBe(false);
    expect(getQuery).not.toHaveBeenCalled();
  });

  it("patches the linked clip with the new asset", async () => {
    seedBoard("tl-1");
    getQuery.mockResolvedValue({
      id: "tl-1",
      updatedAt: "rev-1",
      tracks: [track],
      clips: [shotClip(), shotClip({ storyboardShotId: "shot-2" })],
      markers: []
    });
    updateMutate.mockResolvedValue({});

    const result = await syncShotClipToTimeline(
      "board-1",
      "shot-1",
      "new-clip"
    );

    expect(result).toBe(true);
    expect(updateMutate).toHaveBeenCalledTimes(1);
    const arg = updateMutate.mock.calls[0][0];
    expect(arg.id).toBe("tl-1");
    expect(arg.baseUpdatedAt).toBe("rev-1");
    const clips: TimelineClip[] = arg.document.clips;
    const patched = clips.find((c) => c.storyboardShotId === "shot-1");
    expect(patched?.currentAssetId).toBe("new-clip");
    expect(patched?.status).toBe("generated");
    const other = clips.find((c) => c.storyboardShotId === "shot-2");
    expect(other?.currentAssetId).toBe("old-clip");
  });

  it("leaves clips of another board alone", async () => {
    seedBoard("tl-1");
    getQuery.mockResolvedValue({
      id: "tl-1",
      updatedAt: "rev-1",
      tracks: [track],
      clips: [shotClip({ storyboardBoardId: "board-2" })],
      markers: []
    });

    const result = await syncShotClipToTimeline(
      "board-1",
      "shot-1",
      "new-clip"
    );

    expect(result).toBe(false);
    expect(updateMutate).not.toHaveBeenCalled();
  });

  it("skips the update when the clip already has the asset", async () => {
    seedBoard("tl-1");
    getQuery.mockResolvedValue({
      id: "tl-1",
      updatedAt: "rev-1",
      tracks: [track],
      clips: [shotClip({ currentAssetId: "new-clip" })],
      markers: []
    });

    const result = await syncShotClipToTimeline(
      "board-1",
      "shot-1",
      "new-clip"
    );

    expect(result).toBe(false);
    expect(updateMutate).not.toHaveBeenCalled();
  });

  it("swallows errors and returns false", async () => {
    seedBoard("tl-1");
    getQuery.mockRejectedValue(new Error("boom"));
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    const result = await syncShotClipToTimeline(
      "board-1",
      "shot-1",
      "new-clip"
    );
    expect(result).toBe(false);
    warn.mockRestore();
  });

  it("invalidates the cached timeline.get query for the sequence after a patch (F5)", async () => {
    seedBoard("tl-1");
    getQuery.mockResolvedValue({
      id: "tl-1",
      updatedAt: "rev-1",
      tracks: [track],
      clips: [shotClip()],
      markers: []
    });
    updateMutate.mockResolvedValue({});
    const invalidateSpy = jest.spyOn(queryClient, "invalidateQueries");

    await syncShotClipToTimeline("board-1", "shot-1", "new-clip");

    expect(invalidateSpy).toHaveBeenCalledTimes(1);
    const predicate = invalidateSpy.mock.calls[0][0]?.predicate;
    if (!predicate) {
      throw new Error("invalidateQueries was called without a predicate");
    }
    expect(
      predicate(
        stub<Query>({
          queryKey: [["timeline", "get"], { input: { id: "tl-1" } }]
        })
      )
    ).toBe(true);
    expect(
      predicate(
        stub<Query>({
          queryKey: [["timeline", "get"], { input: { id: "other" } }]
        })
      )
    ).toBe(false);
    invalidateSpy.mockRestore();
  });

  it("does not invalidate the timeline.get cache when the sync is a no-op", async () => {
    seedBoard("tl-1");
    getQuery.mockResolvedValue({
      id: "tl-1",
      updatedAt: "rev-1",
      tracks: [track],
      clips: [shotClip({ currentAssetId: "new-clip" })],
      markers: []
    });
    const invalidateSpy = jest.spyOn(queryClient, "invalidateQueries");

    await syncShotClipToTimeline("board-1", "shot-1", "new-clip");

    expect(invalidateSpy).not.toHaveBeenCalled();
    invalidateSpy.mockRestore();
  });

  it("updates source in/out windows for owner and covered shots when coverage shifts (F21)", async () => {
    seedBoard("tl-1");
    const store = useStoryboardStore.getState();
    store.upsertShot("board-1", {
      type: "shot",
      id: "own",
      index: 0,
      action: "owner",
      status: "rendered",
      clip: {
        type: "video",
        asset_id: "take-2",
        duration: 10,
        covers: [
          { shot_id: "own", start_seconds: 0, end_seconds: 5 },
          { shot_id: "follower", start_seconds: 5, end_seconds: 10 }
        ]
      }
    });
    store.upsertShot("board-1", {
      type: "shot",
      id: "follower",
      index: 1,
      action: "follower",
      status: "rendered",
      covered_by: { shot_id: "own", start_seconds: 5, end_seconds: 10 }
    });
    let currentClips: TimelineClip[] = [
      shotClip({
        id: "own-v",
        storyboardShotId: "own",
        currentAssetId: "take-1",
        inPointMs: 0,
        outPointMs: 3000,
        startMs: 0,
        durationMs: 3000
      }),
      shotClip({
        id: "follower-v",
        storyboardShotId: "follower",
        currentAssetId: "take-1",
        inPointMs: 3000,
        outPointMs: 8000,
        startMs: 3000,
        durationMs: 5000
      })
    ];
    getQuery.mockImplementation(async () => ({
      id: "tl-1",
      updatedAt: "rev-1",
      tracks: [track],
      clips: currentClips,
      markers: []
    }));
    updateMutate.mockImplementation(
      async (input: { document: { clips: TimelineClip[] } }) => {
        currentClips = input.document.clips;
        return {};
      }
    );

    expect(await syncShotClipToTimeline("board-1", "own", "take-2")).toBe(true);
    expect(await syncShotClipToTimeline("board-1", "follower", "take-2")).toBe(
      true
    );

    expect(currentClips[0]).toMatchObject({
      currentAssetId: "take-2",
      inPointMs: 0,
      outPointMs: 5000
    });
    expect(currentClips[1]).toMatchObject({
      currentAssetId: "take-2",
      inPointMs: 5000,
      outPointMs: 10000
    });
  });

  it("checks the current storyboard selection on the first attempt without needing a CAS conflict (F22)", async () => {
    seedBoard("tl-1");
    useStoryboardStore
      .getState()
      .upsertShot("board-1", renderedShot("shot-1", 0, []));
    useStoryboardStore.getState().setShotClip("board-1", "shot-1", {
      type: "video",
      asset_id: "take-B"
    });
    getQuery.mockResolvedValue({
      id: "tl-1",
      updatedAt: "rev-1",
      tracks: [track],
      clips: [shotClip({ currentAssetId: "old-clip" })],
      markers: []
    });
    updateMutate.mockResolvedValue({});

    expect(await syncShotClipToTimeline("board-1", "shot-1", "take-A")).toBe(
      true
    );
    expect(updateMutate).toHaveBeenCalledTimes(1);
    expect(writtenClips()[0].currentAssetId).toBe("take-B");
  });

  it("serializes concurrent board syncs so stale pick A cannot overwrite pick B without CAS conflict (F22)", async () => {
    seedBoard("tl-1");
    useStoryboardStore
      .getState()
      .upsertShot("board-1", renderedShot("shot-1", 0, []));
    useStoryboardStore.getState().setShotClip("board-1", "shot-1", {
      type: "video",
      asset_id: "take-A"
    });

    let rev = 1;
    let currentClips = [shotClip({ currentAssetId: "old-clip" })];
    let releaseFirstGet: () => void = () => {};
    let getCount = 0;

    getQuery.mockImplementation(async () => {
      getCount += 1;
      if (getCount === 1) {
        await new Promise<void>((resolve) => {
          releaseFirstGet = resolve;
        });
      }
      return {
        id: "tl-1",
        updatedAt: `rev-${rev}`,
        tracks: [track],
        clips: currentClips,
        markers: []
      };
    });
    updateMutate.mockImplementation(
      async (input: { document: { clips: TimelineClip[] } }) => {
        rev += 1;
        currentClips = input.document.clips;
        return {};
      }
    );

    const syncA = syncShotClipToTimeline("board-1", "shot-1", "take-A");
    // Wait a microtask so syncA enters getQuery, then user picks B.
    await Promise.resolve();
    useStoryboardStore.getState().setShotClip("board-1", "shot-1", {
      type: "video",
      asset_id: "take-B"
    });
    const syncB = syncShotClipToTimeline("board-1", "shot-1", "take-B");

    releaseFirstGet();
    await Promise.all([syncA, syncB]);

    expect(currentClips[0].currentAssetId).toBe("take-B");
  });

  it("clears obsolete bounded scene trims when syncing a standalone take with unknown duration (F21)", async () => {
    seedBoard("tl-1");
    const store = useStoryboardStore.getState();
    store.upsertShot("board-1", {
      type: "shot",
      id: "follower",
      index: 1,
      action: "former follower now standalone",
      status: "rendered",
      covered_by: null,
      clip: {
        type: "video",
        uri: "asset://solo-no-duration",
        asset_id: "solo-no-duration"
      }
    });
    let currentClips: TimelineClip[] = [
      shotClip({
        id: "follower-v",
        storyboardShotId: "follower",
        currentAssetId: "scene-take-1",
        inPointMs: 5000,
        outPointMs: 10000,
        startMs: 5000,
        durationMs: 5000
      }),
      shotClip({
        id: "follower-a",
        mediaType: "audio",
        storyboardElementId: "$source-audio",
        storyboardShotId: "follower",
        currentAssetId: "scene-take-1",
        inPointMs: 5000,
        outPointMs: 10000,
        startMs: 5000,
        durationMs: 5000
      })
    ];
    getQuery.mockImplementation(async () => ({
      id: "tl-1",
      updatedAt: "rev-1",
      tracks: [track],
      clips: currentClips,
      markers: []
    }));
    updateMutate.mockImplementation(
      async (input: { document: { clips: TimelineClip[] } }) => {
        currentClips = input.document.clips;
        return {};
      }
    );

    expect(
      await syncShotClipToTimeline(
        "board-1",
        "follower",
        "solo-no-duration",
        { sourceWindow: null }
      )
    ).toBe(true);

    expect(currentClips[0]).toMatchObject({
      currentAssetId: "solo-no-duration",
      inPointMs: 0
    });
    expect(currentClips[0].outPointMs).toBeUndefined();
    expect(currentClips[1]).toMatchObject({
      currentAssetId: "solo-no-duration",
      inPointMs: 0
    });
    expect(currentClips[1].outPointMs).toBeUndefined();
  });
});

// ── Joint assembly: both back-sync paths against one sequence ────────────────

const voicedLine = (id: string, durationMs: number) => ({
  id,
  speakerId: "speaker-1",
  text: `text of ${id}`,
  currentTakeId: `take-${id}`,
  takes: [
    {
      id: `take-${id}`,
      assetId: `asset-${id}`,
      durationMs,
      words: [{ word: id, startMs: 0, endMs: durationMs }],
      textSnapshot: `text of ${id}`,
      voiceSnapshot: null,
      createdAt: "2026-01-01T00:00:00.000Z"
    }
  ]
});

const renderedShot = (id: string, index: number, lineIds: string[]): Shot => ({
  type: "shot",
  id,
  index,
  action: `action of ${id}`,
  status: "rendered",
  clip: { type: "video", asset_id: `clip-${id}` },
  script_line_ids: lineIds
});

const sections: ScriptSection[] = [
  {
    id: "section-1",
    title: "Act one",
    lines: [voicedLine("line-1", 2000), voicedLine("line-2", 3000)]
  }
];

const cast = [
  {
    id: "speaker-1",
    name: "Ada",
    voice: { provider: "elevenlabs", model: "v3", voice: "rachel" }
  }
];

/** The document both modules are pointed at: one board, one script, one cut. */
const jointSequence = () => {
  const assembled = buildLinkedTimeline({
    boardId: "board-1",
    shots: [
      renderedShot("shot-1", 0, ["line-1"]),
      renderedShot("shot-2", 1, ["line-2"])
    ],
    script: { scriptId: "script-1", cast, sections }
  });
  return {
    id: "tl-1",
    updatedAt: "rev-1",
    tracks: assembled.tracks,
    clips: assembled.clips,
    markers: []
  };
};

const seedJoint = (): void => {
  seedBoard("tl-1");
  useScriptStore.getState().loadScript("script-1", {
    title: "S",
    cast,
    sections,
    timelineId: "tl-1",
    storyboardId: "board-1"
  });
};

const newTake: ScriptTake = {
  id: "take-line-1-b",
  assetId: "asset-line-1-b",
  durationMs: 5000,
  words: [{ word: "again", startMs: 0, endMs: 400 }],
  textSnapshot: "text of line-1",
  voiceSnapshot: null,
  createdAt: "2026-02-01T00:00:00.000Z"
};

describe("back-sync into a jointly assembled sequence", () => {
  it("stamps both linkage families onto every voiceover clip", () => {
    const sequence = jointSequence();
    const voice = sequence.clips.filter((c) => c.scriptLineId);
    expect(voice).toHaveLength(2);
    for (const clip of voice) {
      expect(clip.scriptId).toBe("script-1");
      expect(clip.scriptLineId).toBeTruthy();
      expect(clip.storyboardBoardId).toBe("board-1");
      expect(clip.storyboardShotId).toBeTruthy();
    }
  });

  it("re-voicing a line patches its voiceover clip and leaves the later one in place", async () => {
    seedJoint();
    getQuery.mockResolvedValue(jointSequence());
    updateMutate.mockResolvedValue({});

    const result = await syncLineClipToTimeline("script-1", "line-1", newTake);

    expect(result).toBe(true);
    const clips = writtenClips();
    const patched = clips.find((c) => c.scriptLineId === "line-1");
    expect(patched?.currentAssetId).toBe("asset-line-1-b");
    expect(patched?.durationMs).toBe(5000);
    expect(patched?.caption?.words).toEqual([
      { word: "again", startMs: 0, endMs: 400 }
    ]);
    // The other line's clip keeps its take and its placement.
    const later = clips.find((c) => c.scriptLineId === "line-2");
    expect(later?.currentAssetId).toBe("asset-line-2");
    expect(later?.startMs).toBe(2000);
  });

  it("re-voicing does not touch the storyboard's shot clips", async () => {
    seedJoint();
    const sequence = jointSequence();
    getQuery.mockResolvedValue(sequence);
    updateMutate.mockResolvedValue({});

    await syncLineClipToTimeline("script-1", "line-1", newTake);

    const before = sequence.clips.filter((c) => c.mediaType === "video");
    const after = writtenClips().filter((c) => c.mediaType === "video");
    expect(after).toEqual(before);
  });

  it("revising a shot patches its shot clip in the same sequence", async () => {
    seedJoint();
    getQuery.mockResolvedValue(jointSequence());
    updateMutate.mockResolvedValue({});

    const result = await syncShotClipToTimeline(
      "board-1",
      "shot-1",
      "clip-1-b"
    );

    expect(result).toBe(true);
    const clips = writtenClips();
    const patched = clips.find(
      (c) => c.mediaType === "video" && c.storyboardShotId === "shot-1"
    );
    expect(patched?.currentAssetId).toBe("clip-1-b");
    const other = clips.find(
      (c) => c.mediaType === "video" && c.storyboardShotId === "shot-2"
    );
    expect(other?.currentAssetId).toBe("clip-shot-2");
  });

  it("revising a shot does not touch the script's voiceover clips", async () => {
    seedJoint();
    const sequence = jointSequence();
    getQuery.mockResolvedValue(sequence);
    updateMutate.mockResolvedValue({});

    await syncShotClipToTimeline("board-1", "shot-1", "clip-1-b");

    const before = sequence.clips.filter((c) => c.scriptLineId);
    const after = writtenClips().filter((c) => c.scriptLineId);
    expect(after).toEqual(before);
  });

  it("revising a shot hands the new take to its audio twin too", async () => {
    seedJoint();
    getQuery.mockResolvedValue(jointSequence());
    updateMutate.mockResolvedValue({});

    await syncShotClipToTimeline("board-1", "shot-1", "clip-1-b");

    const clips = writtenClips();
    const twin = clips.find(
      (c) =>
        c.mediaType === "audio" &&
        c.storyboardShotId === "shot-1" &&
        !c.scriptLineId
    );
    expect(twin?.currentAssetId).toBe("clip-1-b");
    expect(twin?.status).toBe("generated");
  });
});
