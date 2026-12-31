import { useTimelineStore } from "../../../editor_host/timeline/TimelineStore";
import type { TimelineClip, TimelineTrack } from "@nodetool-ai/timeline";

const track = (
  id: string,
  type: TimelineTrack["type"],
  index: number
): TimelineTrack =>
  ({
    id,
    type,
    name: id,
    index,
    visible: true,
    muted: false,
    locked: false
  }) as TimelineTrack;

const clip = (
  id: string,
  trackId: string,
  mediaType: TimelineClip["mediaType"]
): TimelineClip =>
  ({
    id,
    trackId,
    name: id,
    startMs: 1000,
    durationMs: 1000,
    mediaType,
    sourceType: "imported",
    status: "generated",
    locked: false,
    versions: []
  }) as TimelineClip;

describe("moving a clip to a track of another kind", () => {
  beforeEach(() => {
    useTimelineStore.setState({
      tracks: [track("v1", "video", 0), track("a1", "audio", 1)],
      clips: [clip("v", "v1", "video"), clip("a", "a1", "audio")],
      linkedSelection: true
    });
  });

  it("refuses a video clip on an audio track, as native does", () => {
    useTimelineStore.getState().moveClip("v", 500, "a1");
    const moved = useTimelineStore.getState().clips.find((c) => c.id === "v")!;
    expect(moved.trackId).toBe("v1");
    expect(moved.startMs).toBe(1000);
  });

  it("refuses a selection whose primary clip does not fit the track", () => {
    useTimelineStore
      .getState()
      .moveSelectedClips("a", new Set(["a"]), 500, "v1");
    const moved = useTimelineStore.getState().clips.find((c) => c.id === "a")!;
    expect(moved.trackId).toBe("a1");
    expect(moved.startMs).toBe(1000);
  });

  it("still moves a clip to a track that holds its media", () => {
    useTimelineStore.setState({
      tracks: [track("v1", "video", 0), track("v2", "video", 1)]
    });
    useTimelineStore.getState().moveClip("v", 500, "v2");
    const moved = useTimelineStore.getState().clips.find((c) => c.id === "v")!;
    expect(moved.trackId).toBe("v2");
    expect(moved.startMs).toBe(1500);
  });
});
