// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ThemeProvider } from "@mui/material/styles";
import { afterEach, describe, expect, it } from "vitest";
import { createMemoryHost } from "@nodetool-ai/editor-host-memory";
import { EditorHostProvider } from "@nodetool-ai/editor-kit/host";
import { EnglishEditorLocaleProvider } from "@nodetool-ai/editor-kit/locale";
import { ThemeNodetool } from "@nodetool-ai/ui";
import type { Asset } from "@nodetool-ai/protocol";
import type { TimelineSequence, TimelineTrack } from "@nodetool-ai/timeline";
import { TimelineBindingsContext, type TimelineBindings } from "../src/bindings.js";
import { TrackLane } from "../src/components/Tracks/TrackLane.js";
import english from "../src/locales/en.js";
import { createTimelineInstance, TimelineProvider } from "../src/stores/TimelineInstance.js";

afterEach(cleanup);

const videoTrack: TimelineTrack = {
  id: "v1",
  name: "Video 1",
  type: "video",
  order: 0,
  visible: true,
  locked: false
};

const baseSequence: TimelineSequence = {
  id: "seq-1",
  projectId: "proj-1",
  name: "Test",
  width: 1920,
  height: 1080,
  fps: 30,
  durationMs: 5000,
  tracks: [videoTrack],
  clips: [],
  markers: [],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z"
};

function renderLane(bindings: TimelineBindings = {}) {
  const host = createMemoryHost();
  const instance = createTimelineInstance();
  instance.doc.getState().loadSequence(baseSequence);
  const rendered = render(
    <EditorHostProvider host={host}>
      <EnglishEditorLocaleProvider english={english}>
        <ThemeProvider theme={ThemeNodetool}>
          <TimelineProvider instance={instance}>
            <TimelineBindingsContext.Provider value={bindings}>
              <TrackLane track={videoTrack} />
            </TimelineBindingsContext.Provider>
          </TimelineProvider>
        </ThemeProvider>
      </EnglishEditorLocaleProvider>
    </EditorHostProvider>
  );
  return { host, instance, ...rendered };
}

describe("TrackLane optional bindings", () => {
  it("imports a dropped video as a single clip when importVideoWithAudio is absent", () => {
    const asset: Asset = {
      id: "asset-video-1",
      user_id: "u1",
      parent_id: "p1",
      name: "clip.mp4",
      content_type: "video/mp4",
      duration: 2.5,
      created_at: "2026-01-01T00:00:00.000Z",
      updated_at: "2026-01-01T00:00:00.000Z"
    };
    const { host, instance, getByTestId } = renderLane({
      deserializeDragData: () => ({ type: "asset", payload: asset })
    });
    try {
      const lane = getByTestId("track-lane-v1");
      const dropEvent = new Event("drop", { bubbles: true, cancelable: true });
      Object.defineProperties(dropEvent, {
        clientX: { value: 100 },
        dataTransfer: { value: { types: ["asset"], getData: () => "" } }
      });
      fireEvent(lane, dropEvent);
      const clips = instance.doc.getState().clips;
      expect(clips).toHaveLength(1);
      expect(clips[0]?.mediaType).toBe("video");
      expect(clips[0]?.currentAssetId).toBe("asset-video-1");
    } finally {
      host.dispose();
    }
  });

  it("hides picker and blockout menu items when their bindings are absent", () => {
    const { host, getByTestId } = renderLane({});
    try {
      fireEvent.contextMenu(getByTestId("track-lane-v1"), { clientX: 40, clientY: 20 });
      expect(screen.getByText(english["i18n-next119"].trackLane.addText)).toBeTruthy();
      expect(screen.queryByText(english["i18n-next119"].trackLane.addBlockoutSet)).toBeNull();
      expect(screen.queryByText(english["i18n-next119"].trackLane.addGeneratedClipHere)).toBeNull();
    } finally {
      host.dispose();
    }
  });

  it("shows picker and blockout menu items when their bindings are provided", () => {
    const { host, getByTestId } = renderLane({
      AddClipMenu: () => null,
      addBlockoutSet: async () => {}
    });
    try {
      fireEvent.contextMenu(getByTestId("track-lane-v1"), { clientX: 40, clientY: 20 });
      expect(screen.getByText(english["i18n-next119"].trackLane.addBlockoutSet)).toBeTruthy();
      expect(screen.getByText(english["i18n-next119"].trackLane.addGeneratedClipHere)).toBeTruthy();
    } finally {
      host.dispose();
    }
  });
});
