/**
 * TracksRegion empty-area drop — dropping a media asset on empty space
 * auto-creates a track. A VIDEO drop must ALSO create the linked audio track
 * (extracted audio), matching the per-lane drop path; a non-video drop must not
 * trigger extraction.
 *
 * Regression: the empty-area path used to call addImportedClip directly, so
 * dropping a video to create a new track skipped audio extraction.
 */
import { stub } from "../../../../test-utils/doubles";
import { describe, it, expect, beforeEach, jest } from "@jest/globals";
import {
  act,
  createEvent,
  fireEvent,
  render,
  screen
} from "@testing-library/react";
import { ThemeProvider } from "@mui/material/styles";

import { WebTimelineTestProvider } from "../../../../test-utils/WebTimelineTestProvider";
import mockTheme from "../../../../__mocks__/themeMock";
import { TracksRegion } from "@nodetool-ai/timeline-editor/views/Tracks/TracksRegion";
import { TRACK_HEADER_WIDTH_VAR } from "@nodetool-ai/timeline-editor/views/Tracks/TrackHeader";
import {
  createTimelineInstance,
  type TimelineInstance
} from "../../../../editor_host/timeline/TimelineInstance";
import { useTimelineStore } from "../../../../editor_host/timeline/TimelineStore";
import { useTimelineUIStore } from "../../../../editor_host/timeline/TimelineUIStore";
import type { Asset } from "../../../../stores/ApiTypes";
import { makeClip } from "@nodetool-ai/timeline";

/** The slice of `Response` the video-audio import path reads back. */
type AudioExtractionResponse = {
  ok: boolean;
  status?: number;
  json?: () => Promise<{
    has_audio: boolean;
    asset?: { id: string; duration?: number; content_type?: string };
  }>;
};

const restFetchMock =
  jest.fn<(...args: unknown[]) => Promise<AudioExtractionResponse>>();
jest.mock("../../../../lib/rest-fetch", () => ({
  restFetch: (...args: unknown[]) => restFetchMock(...args)
}));

function makeAsset(overrides: Partial<Asset> = {}): Asset {
  return {
    id: "vid-1",
    user_id: "u1",
    parent_id: "root",
    name: "clip.mp4",
    content_type: "video/mp4",
    workflow_id: null,
    created_at: "2024-01-01T00:00:00Z",
    get_url: "https://cdn.example.com/clip.mp4",
    thumb_url: null,
    // A real duration so the client-side duration probe is skipped.
    duration: 5,
    ...overrides
  } as Asset;
}

// Minimal DataTransfer carrying a single-asset drag via the legacy "asset" key
// that deserializeDragData reads.
function dataTransferFor(asset: Asset): DataTransfer {
  const data: Record<string, string> = { asset: JSON.stringify(asset) };
  return stub<DataTransfer>({
    types: ["asset"],
    dropEffect: "none",
    effectAllowed: "all",
    getData: (k: string) => data[k] ?? "",
    setData: () => {}
  });
}

const renderRegion = (instance?: TimelineInstance) =>
  render(
    <ThemeProvider theme={mockTheme}>
      <WebTimelineTestProvider instance={instance}>
        <TracksRegion heightPx={400} />
      </WebTimelineTestProvider>
    </ThemeProvider>
  );

describe("TracksRegion empty-area drop", () => {
  beforeEach(() => {
    restFetchMock.mockReset();
    restFetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ has_audio: true, asset: { id: "aud-1", duration: 5 } })
    });
    act(() => {
      useTimelineStore.getState().reset();
      useTimelineUIStore.setState({ dropMode: "overwrite" });
    });
  });

  it("keeps the header column's width with no tracks, so empty lanes start at the ruler's zero", () => {
    // Study 6: with no tracks the header column collapsed to its border, the
    // lanes began under the header area, and a first drop at the ruler's
    // 0.2 s landed one header width (3.4 s at 100 %) later.
    const { container } = renderRegion();
    const lanes = screen.getByTestId("tracks-scroll-area");
    const header = lanes.previousElementSibling as HTMLElement;
    const widthVar = (
      container.querySelector(`[style*="${TRACK_HEADER_WIDTH_VAR}"]`) as
        | HTMLElement
        | null
    )?.style.getPropertyValue(TRACK_HEADER_WIDTH_VAR);
    expect(useTimelineStore.getState().tracks).toHaveLength(0);
    expect(widthVar).toMatch(/^\d+px$/);
    expect(header.style.width).toBe(widthVar);
  });

  it("creates a linked audio track when a VIDEO is dropped on empty space", async () => {
    renderRegion();
    const dropArea = screen.getByTestId("tracks-drop-area");

    await act(async () => {
      fireEvent.drop(dropArea, { dataTransfer: dataTransferFor(makeAsset()) });
    });

    const { tracks, clips } = useTimelineStore.getState();
    expect(tracks.some((t) => t.type === "video")).toBe(true);
    expect(tracks.some((t) => t.type === "audio")).toBe(true);

    const video = clips.find((c) => c.mediaType === "video");
    const audio = clips.find((c) => c.mediaType === "audio");
    expect(video).toBeDefined();
    expect(audio).toBeDefined();
    expect(video?.linkId).toBeTruthy();
    expect(audio?.linkId).toBe(video?.linkId);
    expect(restFetchMock).toHaveBeenCalledTimes(1);
  });

  it("creates only an audio track (no extraction) when AUDIO is dropped", async () => {
    renderRegion();
    const dropArea = screen.getByTestId("tracks-drop-area");

    await act(async () => {
      fireEvent.drop(dropArea, {
        dataTransfer: dataTransferFor(
          makeAsset({
            id: "aud-src",
            name: "song.mp3",
            content_type: "audio/mpeg"
          })
        )
      });
    });

    const { tracks, clips } = useTimelineStore.getState();
    expect(tracks.some((t) => t.type === "audio")).toBe(true);
    // Routed through addImportedClip, not importVideoWithAudio: no extraction
    // request, and the single audio clip is unlinked.
    expect(restFetchMock).not.toHaveBeenCalled();
    const audioClips = clips.filter((c) => c.mediaType === "audio");
    expect(audioClips).toHaveLength(1);
    expect(audioClips[0].linkId).toBeUndefined();
  });

  it("accepts a .glb dropped with a generic content type", async () => {
    renderRegion();
    await act(async () => {
      fireEvent.drop(screen.getByTestId("tracks-drop-area"), {
        dataTransfer: dataTransferFor(
          makeAsset({
            id: "glb-1",
            name: "robot.glb",
            content_type: "application/octet-stream"
          })
        )
      });
    });
    expect(
      useTimelineStore.getState().clips.some((c) => c.mediaType === "model3d")
    ).toBe(true);
  });

  it("applies insert mode when an asset is dropped below the existing tracks", async () => {
    restFetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ has_audio: false })
    });
    const instance = createTimelineInstance();
    instance.doc.getState().addTrack("video", "Existing");
    const existingTrackId = instance.doc.getState().tracks[0].id;
    const existing = makeClip({
      trackId: existingTrackId,
      mediaType: "video",
      startMs: 3000,
      durationMs: 1000,
      status: "generated"
    });
    instance.doc.getState().addClip(existing);
    instance.ui.setState({ dropMode: "insert", msPerPx: 10 });
    renderRegion(instance);

    await act(async () => {
      const dropArea = screen.getByTestId("tracks-drop-area");
      const dropEvent = createEvent.drop(dropArea, {
        dataTransfer: dataTransferFor(makeAsset())
      });
      Object.defineProperty(dropEvent, "clientX", { value: 0 });
      fireEvent(dropArea, dropEvent);
    });

    expect(
      instance.doc.getState().clips.find((clip) => clip.id === existing.id)
        ?.startMs
    ).toBe(8000);
  });

  it.each([
    ["video", {}],
    ["audio", { id: "aud-src", name: "song.mp3", content_type: "audio/mpeg" }]
  ])("is one undo entry for a %s drop on empty space (F51)", async (_k, overrides) => {
    const instance = createTimelineInstance();
    renderRegion(instance);
    instance.doc.temporal.getState().clear();

    await act(async () => {
      fireEvent.drop(screen.getByTestId("tracks-drop-area"), {
        dataTransfer: dataTransferFor(makeAsset(overrides as Partial<Asset>))
      });
    });

    expect(instance.doc.getState().clips.length).toBeGreaterThan(0);
    expect(instance.doc.temporal.getState().pastStates.length).toBe(1);
  });
});
