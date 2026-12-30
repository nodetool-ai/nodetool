/**
 * Deleting a line's last take used to delete its clip from the assembled
 * timeline, and undoing the delete never put the clip back, because the sync
 * only patches a clip it can find. The clip now stays.
 */
import { makeClip, makeTrack } from "@nodetool-ai/timeline";
import type { TimelineClip } from "@nodetool-ai/timeline";
import { useScriptStore, type ScriptTake } from "../../../editor_host/script/ScriptStore";
import { syncLineClipToTimeline, undoScript } from "../../../editor_host/scriptTimelineSync";
import { trpcClient } from "../../../trpc/client";

jest.mock("../../../trpc/client", () => ({
  trpcClient: {
    timeline: {
      get: { query: jest.fn() },
      update: { mutate: jest.fn() }
    }
  }
}));

const getQuery = trpcClient.timeline.get.query as jest.Mock;
const updateMutate = trpcClient.timeline.update.mutate as jest.Mock;

const track = makeTrack({ type: "audio", name: "Voiceover", index: 0 });

const take: ScriptTake = {
  id: "t1",
  assetId: "a1",
  durationMs: 1000,
  words: [],
  textSnapshot: "x",
  voiceSnapshot: null,
  createdAt: "2026-01-01T00:00:00.000Z"
};

// A server timeline the sync reads and writes.
let serverClips: TimelineClip[] = [];

beforeEach(() => {
  jest.clearAllMocks();
  serverClips = [
    makeClip({
      trackId: track.id,
      mediaType: "audio",
      sourceType: "generated",
      status: "generated",
      scriptId: "s1",
      scriptLineId: "l1",
      currentAssetId: "a1",
      durationMs: 1000
    })
  ];
  getQuery.mockImplementation(async () => ({
    tracks: [track],
    clips: serverClips,
    markers: [],
    updatedAt: "rev"
  }));
  updateMutate.mockImplementation(
    async ({ document }: { document: { clips: TimelineClip[] } }) => {
      serverClips = document.clips;
      return {};
    }
  );
  useScriptStore.setState({ scripts: {}, history: {} });
  useScriptStore.getState().loadScript("s1", {
    title: "S",
    cast: [],
    sections: [
      {
        id: "sec",
        lines: [{ id: "l1", text: "x", takes: [take], currentTakeId: "t1" }]
      }
    ],
    timelineId: "tl-1",
    storyboardId: null
  });
});

describe("deleting a line's last take, then undo", () => {
  it("keeps the clip on the timeline throughout", async () => {
    // What the take gallery's delete does.
    useScriptStore.getState().removeTake("s1", "l1", "t1");
    await syncLineClipToTimeline("s1", "l1", null);
    expect(serverClips.map((clip) => clip.scriptLineId)).toEqual(["l1"]);

    undoScript("s1");
    const line = useScriptStore.getState().getScript("s1")?.sections[0].lines[0];
    expect(line?.currentTakeId).toBe("t1");
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(serverClips.map((clip) => clip.scriptLineId)).toEqual(["l1"]);
  });
});
