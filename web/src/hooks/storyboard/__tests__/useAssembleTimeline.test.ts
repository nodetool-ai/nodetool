import { renderHook } from "@testing-library/react";
import { act } from "react";
import { makeClip, makeTrack } from "@nodetool-ai/timeline";
import type { TimelineClip } from "@nodetool-ai/timeline";
import type { Shot } from "@nodetool-ai/protocol";
import { useAssembleTimeline } from "../../../editor_host/storyboard/useAssembleTimeline";
import {
  useStoryboardStore,
  type StoryboardBoard
} from "../../../editor_host/storyboard/StoryboardStore";
import {
  useScriptStore,
  type ScriptTake
} from "../../../editor_host/script/ScriptStore";
import {
  useWorkspaceTabsStore,
  isTabInScope
} from "../../../stores/WorkspaceTabsStore";
import { trpcClient } from "../../../trpc/client";
import { useNotificationStore } from "../../../stores/NotificationStore";
import { queryClient } from "../../../queryClient";
import type { Query, QueryKey } from "@tanstack/react-query";
import { asMock, stub } from "../../../test-utils/doubles";

jest.mock("../../../trpc/client", () => ({
  trpcClient: {
    timeline: {
      get: { query: jest.fn() },
      create: { mutate: jest.fn() },
      update: { mutate: jest.fn() },
      delete: { mutate: jest.fn() }
    },
    scripts: { get: { query: jest.fn() } },
    storyboards: { get: { query: jest.fn() } }
  }
}));

const mustPredicate = (
  predicate: ((query: Query) => boolean) | undefined
): ((query: { queryKey: QueryKey }) => boolean) => {
  if (!predicate) {
    throw new Error("invalidateQueries was called without a predicate.");
  }
  return (query) => predicate(stub<Query>(query));
};

const getQuery = asMock(trpcClient.timeline.get.query);
const createMutate = asMock(trpcClient.timeline.create.mutate);
const updateMutate = asMock(trpcClient.timeline.update.mutate);
const scriptQuery = asMock(trpcClient.scripts.get.query);
const mediaDurations = new Map<string, number>();
const createElement = document.createElement.bind(document);

const renderedShot = (id: string, extra: Partial<Shot> = {}): Shot => ({
  type: "shot",
  id,
  index: 0,
  action: "A lighthouse at dusk",
  status: "rendered",
  clip: {
    type: "video",
    asset_id: `clip-${id}`,
    uri: `https://cdn.test/${id}.mp4`
  },
  duration_seconds: 30,
  ...extra
});

const seedBoard = (
  boardId: string,
  overrides: Partial<StoryboardBoard> = {}
): void => {
  useStoryboardStore.getState().loadBoard(boardId, {
    screenplay: null,
    shots: [renderedShot("shot-a")],
    title: "My film",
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
    timelineId: null,
    ...overrides
  });
};

const take = (): ScriptTake => ({
  id: "take-a",
  assetId: "voice-a",
  durationMs: 2000,
  words: [],
  textSnapshot: "Hello",
  voiceSnapshot: null,
  createdAt: "2026-01-01T00:00:00.000Z"
});

const seedScript = (scriptId: string): void => {
  useScriptStore.getState().loadScript(scriptId, {
    title: "My script",
    cast: [],
    sections: [
      {
        id: "s1",
        lines: [
          {
            id: "line-a",
            text: "Hello",
            takes: [take()],
            currentTakeId: "take-a"
          }
        ]
      }
    ],
    timelineId: null,
    storyboardId: null
  });
};

/** A board whose single rendered shot covers the seeded script's only line. */
const seedLinkedPair = (boardId: string, scriptId: string): void => {
  seedScript(scriptId);
  seedBoard(boardId, {
    shots: [renderedShot("shot-a", { script_line_ids: ["line-a"] })],
    screenplay: {
      type: "screenplay",
      id: "sp-1",
      title: "My film",
      shots: [],
      script_id: scriptId,
      narration: "The light had always obeyed her."
    }
  });
};

beforeEach(() => {
  jest.clearAllMocks();
  asMock(trpcClient.storyboards.get.query).mockResolvedValue({
    projectId: "proj-1"
  });
  mediaDurations.clear();
  jest
    .spyOn(document, "createElement")
    .mockImplementation((tagName, options) => {
      const element = createElement(tagName, options);
      if (tagName !== "video") return element;
      if (!(element instanceof HTMLVideoElement)) return element;
      const video = element;
      let src = "";
      Object.defineProperties(video, {
        duration: { get: () => mediaDurations.get(src) ?? 30 },
        src: {
          get: () => src,
          set: (value: string) => {
            src = value;
            queueMicrotask(() =>
              video.onloadedmetadata?.(new Event("loadedmetadata"))
            );
          }
        }
      });
      video.load = jest.fn();
      return video;
    });
  useStoryboardStore.setState({ boards: {}, serverRevisions: {} });
  useScriptStore.setState({
    scripts: {},
    serverRevisions: {},
    saveStatus: {},
    voicingLineIds: {}
  });
  jest
    .spyOn(useWorkspaceTabsStore.getState(), "openTab")
    .mockImplementation(() => "tab-1");
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe("useAssembleTimeline", () => {
  it("measures rendered media and uses those durations for the cut", async () => {
    seedBoard("board-1", {
      shots: [
        renderedShot("shot-a", { index: 0, duration_seconds: 2 }),
        renderedShot("shot-b", { index: 1, duration_seconds: 9 })
      ]
    });
    mediaDurations.set("https://cdn.test/shot-a.mp4", 5.184);
    mediaDurations.set("https://cdn.test/shot-b.mp4", 3.2);
    createMutate.mockResolvedValue({ id: "tl-new" });
    updateMutate.mockResolvedValue({});

    const { result } = renderHook(() => useAssembleTimeline());
    await act(async () => {
      await result.current.assemble("board-1");
    });

    const document = updateMutate.mock.calls[0][0].document;
    const picture = document.clips.filter(
      (clip: TimelineClip) => clip.mediaType === "video"
    );
    expect(picture.map((clip: TimelineClip) => clip.durationMs)).toEqual([
      5184, 3200
    ]);
    expect(picture.map((clip: TimelineClip) => clip.startMs)).toEqual([
      0, 5184
    ]);
  });

  it("creates a sequence, links the board, and opens the tab", async () => {
    seedBoard("board-1");
    createMutate.mockResolvedValue({ id: "tl-new" });
    updateMutate.mockResolvedValue({});
    const invalidateSpy = jest.spyOn(queryClient, "invalidateQueries");

    const { result } = renderHook(() => useAssembleTimeline());
    let out: Awaited<ReturnType<typeof result.current.assemble>>;
    await act(async () => {
      out = await result.current.assemble("board-1");
    });

    expect(out!.sequenceId).toBe("tl-new");
    expect(out!.clipCount).toBe(1);
    expect(out!.reassembled).toBe(false);
    expect(out!.skippedLineIds).toEqual([]);
    expect(useStoryboardStore.getState().getBoard("board-1")?.timelineId).toBe(
      "tl-new"
    );
    expect(scriptQuery).not.toHaveBeenCalled();

    // F5: the cached `timeline.get` query for the new sequence must be
    // invalidated, or the "Appears in" chip keeps rendering nothing.
    expect(invalidateSpy).toHaveBeenCalledTimes(1);
    const predicate = mustPredicate(invalidateSpy.mock.calls[0][0]?.predicate);
    expect(
      predicate({
        queryKey: [["timeline", "get"], { input: { id: "tl-new" } }]
      })
    ).toBe(true);
    invalidateSpy.mockRestore();
  });

  it("persists a still-only board as picture clips", async () => {
    seedBoard("board-still", {
      shots: [
        renderedShot("still", {
          clip: null,
          keyframe: { type: "image", asset_id: "still-asset" }
        })
      ]
    });
    createMutate.mockResolvedValue({ id: "tl-new" });
    updateMutate.mockResolvedValue({});
    const { result } = renderHook(() => useAssembleTimeline());
    await act(async () => {
      const assembled = await result.current.assemble("board-still");
      expect(assembled.clipCount).toBe(1);
      expect(assembled.skippedShotIds).toEqual([]);
    });
    expect(updateMutate.mock.calls[0][0].document.clips).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          mediaType: "image",
          currentAssetId: "still-asset"
        })
      ])
    );
  });

  it("preserves graphics-only source timing without inventing picture clips", async () => {
    seedBoard("board-graphics", { shots: [renderedShot("graphics", {
      clip: null, graphics: { mode: "graphics_first", elements: [] }, duration_seconds: 3
    })] });
    createMutate.mockResolvedValue({ id: "tl-graphics" });
    updateMutate.mockResolvedValue({});
    const { result } = renderHook(() => useAssembleTimeline());
    await act(async () => {
      const assembled = await result.current.assemble("board-graphics");
      expect(assembled.clipCount).toBe(0);
      expect(assembled.skippedShotIds).toEqual([]);
    });
    expect(updateMutate).toHaveBeenCalledWith(expect.objectContaining({ durationMs: 3000 }));
  });

  it("rejects a board without a persisted picture before creating a timeline", async () => {
    seedBoard("board-2", {
      shots: [
        {
          type: "shot",
          id: "shot-a",
          index: 0,
          action: "A lighthouse at dusk",
          status: "planned"
        }
      ]
    });
    const { result } = renderHook(() => useAssembleTimeline());
    await act(async () => {
      await expect(result.current.assemble("board-2")).rejects.toThrow(
        /No storyboard picture to assemble/
      );
    });
    expect(createMutate).not.toHaveBeenCalled();
  });

  it("cuts the linked script's takes in with the shots", async () => {
    seedLinkedPair("board-1", "script-1");
    createMutate.mockResolvedValue({ id: "tl-new" });
    updateMutate.mockResolvedValue({});

    const { result } = renderHook(() => useAssembleTimeline());
    await act(async () => {
      await result.current.assemble("board-1");
    });

    const doc = updateMutate.mock.calls[0][0].document;
    expect(doc.tracks.map((t: { name: string }) => t.name)).toEqual([
      "Shots",
      "Shot Audio",
      "Voiceover"
    ]);
    const voice = doc.clips.filter((c: TimelineClip) => c.scriptLineId);
    expect(voice).toHaveLength(1);
    expect(voice[0].scriptId).toBe("script-1");
    expect(voice[0].storyboardShotId).toBe("shot-a");
    // Audio-led: the shot is the length of its line's take, not its 30s target.
    const shotClip = doc.clips.find(
      (c: TimelineClip) => c.mediaType === "video"
    );
    expect(shotClip.durationMs).toBe(2000);
  });

  it("warns when the linked script cannot be read", async () => {
    seedLinkedPair("board-1", "script-1");
    // Nothing in the store, and the server no longer has it.
    useScriptStore.setState({ scripts: {} });
    scriptQuery.mockRejectedValue(new Error("Script not found"));
    createMutate.mockResolvedValue({ id: "tl-new" });
    updateMutate.mockResolvedValue({});

    const { result } = renderHook(() => useAssembleTimeline());
    let out: Awaited<ReturnType<typeof result.current.assemble>>;
    await act(async () => {
      out = await result.current.assemble("board-1");
    });

    expect(out!.sequenceId).toBe("tl-new");
    expect(useNotificationStore.getState().notifications).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "warning",
          content: expect.stringContaining("could not be loaded")
        })
      ])
    );
    const doc = updateMutate.mock.calls[0][0].document;
    expect(doc.tracks.map((t: { name: string }) => t.name)).toEqual([
      "Shots",
      "Shot Audio",
      "Narration"
    ]);
    expect(doc.clips.some((c: TimelineClip) => c.scriptLineId)).toBe(false);
  });

  it("sizes a new sequence from the board's aspect ratio", async () => {
    seedBoard("board-1", { aspectRatio: "9:16" });
    createMutate.mockResolvedValue({ id: "tl-new" });
    updateMutate.mockResolvedValue({});

    const { result } = renderHook(() => useAssembleTimeline());
    await act(async () => {
      await result.current.assemble("board-1");
    });

    expect(createMutate).toHaveBeenCalledWith(
      expect.objectContaining({ width: 1080, height: 1920 })
    );
  });

  it("removes the new timeline and leaves the board unlinked when the cut cannot be written", async () => {
    seedBoard("board-1");
    createMutate.mockResolvedValue({ id: "tl-new" });
    updateMutate.mockRejectedValue(new Error("write failed"));
    asMock(trpcClient.timeline.delete.mutate).mockResolvedValue({ ok: true });

    const { result } = renderHook(() => useAssembleTimeline());
    await act(async () => {
      await expect(result.current.assemble("board-1")).rejects.toThrow(
        "write failed"
      );
    });

    expect(trpcClient.timeline.delete.mutate).toHaveBeenCalledWith({
      id: "tl-new"
    });
    expect(useStoryboardStore.getState().getBoard("board-1")?.timelineId).toBeNull();
  });

  it("re-assembles onto the fresher timeline after a save conflict", async () => {
    seedBoard("board-1", { timelineId: "tl-1" });
    const sequence = (updatedAt: string) => ({
      id: "tl-1",
      updatedAt,
      tracks: [],
      clips: [],
      markers: []
    });
    getQuery
      .mockResolvedValueOnce(sequence("rev-1"))
      .mockResolvedValueOnce(sequence("rev-2"));
    updateMutate
      .mockRejectedValueOnce(
        Object.assign(new Error("conflict"), {
          data: { apiCode: "ALREADY_EXISTS" }
        })
      )
      .mockResolvedValueOnce({});

    const { result } = renderHook(() => useAssembleTimeline());
    await act(async () => {
      await result.current.assemble("board-1");
    });

    expect(updateMutate).toHaveBeenCalledTimes(2);
    expect(updateMutate).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: "tl-1", baseUpdatedAt: "rev-2" })
    );
  });

  it("re-sizes an existing sequence when the board's aspect ratio changed", async () => {
    seedBoard("board-1", { timelineId: "tl-1", aspectRatio: "1:1" });
    getQuery.mockResolvedValue({
      id: "tl-1",
      updatedAt: "rev-1",
      tracks: [],
      clips: [],
      markers: []
    });
    updateMutate.mockResolvedValue({});

    const { result } = renderHook(() => useAssembleTimeline());
    await act(async () => {
      await result.current.assemble("board-1");
    });

    expect(updateMutate).toHaveBeenCalledWith(
      expect.objectContaining({ id: "tl-1", width: 1080, height: 1080 })
    );
  });

  it("re-assembles in place, dropping its own clips but keeping foreign tracks", async () => {
    seedBoard("board-1", { timelineId: "tl-1" });
    const oldShotTrack = makeTrack({ type: "video", name: "Shots", index: 0 });
    const foreignTrack = makeTrack({ type: "audio", name: "Score", index: 1 });
    const oldShotClip: TimelineClip = makeClip({
      trackId: oldShotTrack.id,
      storyboardBoardId: "board-1",
      storyboardShotId: "shot-a",
      currentAssetId: "clip-old"
    });
    const foreignClip: TimelineClip = makeClip({
      trackId: foreignTrack.id,
      mediaType: "audio",
      currentAssetId: "score-1"
    });
    getQuery.mockResolvedValue({
      id: "tl-1",
      updatedAt: "rev-1",
      tracks: [oldShotTrack, foreignTrack],
      clips: [oldShotClip, foreignClip],
      markers: []
    });
    updateMutate.mockResolvedValue({});
    const invalidateSpy = jest.spyOn(queryClient, "invalidateQueries");

    const { result } = renderHook(() => useAssembleTimeline());
    let out: Awaited<ReturnType<typeof result.current.assemble>>;
    await act(async () => {
      out = await result.current.assemble("board-1");
    });

    expect(out!.reassembled).toBe(true);
    expect(out!.sequenceId).toBe("tl-1");
    expect(createMutate).not.toHaveBeenCalled();
    // F5: re-assembly regenerates clip uuids, so the stale query has to go —
    // otherwise the "Appears in" chip can point at a clip id that no longer
    // exists.
    expect(invalidateSpy).toHaveBeenCalledTimes(1);
    const predicate = mustPredicate(invalidateSpy.mock.calls[0][0]?.predicate);
    expect(
      predicate({ queryKey: [["timeline", "get"], { input: { id: "tl-1" } }] })
    ).toBe(true);
    invalidateSpy.mockRestore();
    const doc = updateMutate.mock.calls[0][0].document;
    expect(doc.tracks.map((t: { name: string }) => t.name)).toEqual([
      "Shots",
      "Shot Audio",
      "Score"
    ]);
    expect(
      doc.tracks.some((t: { id: string }) => t.id === oldShotTrack.id)
    ).toBe(false);
    expect(
      doc.clips.some((c: TimelineClip) => c.currentAssetId === "clip-old")
    ).toBe(false);
    expect(
      doc.clips.some((c: TimelineClip) => c.currentAssetId === "score-1")
    ).toBe(true);
    expect(
      doc.clips.some((c: TimelineClip) => c.currentAssetId === "clip-shot-a")
    ).toBe(true);
  });

  it("replaces its own draft music clip instead of stacking a second one", async () => {
    seedBoard("board-1", {
      timelineId: "tl-1",
      screenplay: {
        type: "screenplay",
        id: "sp-1",
        title: "My film",
        shots: [],
        music_prompt: "slow maritime score"
      }
    });
    const shotTrack = makeTrack({ type: "video", name: "Shots", index: 0 });
    const musicTrack = makeTrack({ type: "audio", name: "Music", index: 1 });
    getQuery.mockResolvedValue({
      id: "tl-1",
      updatedAt: "rev-1",
      tracks: [shotTrack, musicTrack],
      clips: [
        makeClip({
          trackId: shotTrack.id,
          storyboardBoardId: "board-1",
          storyboardShotId: "shot-a"
        }),
        // Written by the previous assemble, so it carries the board's stamp.
        makeClip({
          trackId: musicTrack.id,
          mediaType: "audio",
          storyboardBoardId: "board-1",
          prompt: "slow maritime score"
        })
      ],
      markers: []
    });
    updateMutate.mockResolvedValue({});

    const { result } = renderHook(() => useAssembleTimeline());
    await act(async () => {
      await result.current.assemble("board-1");
    });

    const doc = updateMutate.mock.calls[0][0].document;
    expect(
      doc.tracks.filter((t: { name: string }) => t.name === "Music")
    ).toHaveLength(1);
    expect(
      doc.clips.filter((c: TimelineClip) => c.prompt === "slow maritime score")
    ).toHaveLength(1);
  });

  describe("opening the timeline tab inside the active project", () => {
    const openedTimelineTab = (ref: string) =>
      useWorkspaceTabsStore
        .getState()
        .tabs.find((tab) => tab.type === "timeline" && tab.ref === ref);

    beforeEach(() => {
      jest.restoreAllMocks();
      useWorkspaceTabsStore.setState({
        tabs: [],
        activeTabId: null,
        activeProjectId: "proj-1",
        projectSessions: {}
      });
    });

    it("shows a newly created timeline in the active project's tab bar", async () => {
      seedBoard("board-1");
      createMutate.mockResolvedValue({ id: "tl-new", projectId: "proj-1" });
      updateMutate.mockResolvedValue({});

      const { result } = renderHook(() => useAssembleTimeline());
      await act(async () => {
        await result.current.assemble("board-1");
      });

      const tab = openedTimelineTab("tl-new");
      expect(tab).toBeDefined();
      expect(isTabInScope(tab!, "proj-1")).toBe(true);
      expect(useWorkspaceTabsStore.getState().activeTabId).toBe(tab!.id);
    });

    it("shows a re-assembled timeline in its project's tab bar", async () => {
      seedBoard("board-1", { timelineId: "tl-1" });
      getQuery.mockResolvedValue({
        id: "tl-1",
        projectId: "proj-1",
        updatedAt: "rev-1",
        tracks: [],
        clips: [],
        markers: []
      });
      updateMutate.mockResolvedValue({});

      const { result } = renderHook(() => useAssembleTimeline());
      await act(async () => {
        await result.current.assemble("board-1");
      });

      const tab = openedTimelineTab("tl-1");
      expect(tab).toBeDefined();
      expect(isTabInScope(tab!, "proj-1")).toBe(true);
    });
  });
  it("assembles into the storyboard owner after the current project changes", async () => {
    seedBoard("board-owned");
    useWorkspaceTabsStore.setState({
      tabs: [],
      activeTabId: null,
      activeProjectId: "project-a",
      projectSessions: {}
    });
    asMock(trpcClient.storyboards.get.query).mockImplementation(
      async () => {
        useWorkspaceTabsStore.getState().setActiveProjectId("project-b");
        return { projectId: "board-project" };
      }
    );
    createMutate.mockResolvedValue({
      id: "tl-owned",
      projectId: "board-project"
    });
    updateMutate.mockResolvedValue({});
    const { result } = renderHook(() => useAssembleTimeline());
    await act(async () => {
      await result.current.assemble("board-owned");
    });
    expect(createMutate).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: "board-project" })
    );
    expect(useWorkspaceTabsStore.getState().activeProjectId).toBe(
      "board-project"
    );
  });
});
