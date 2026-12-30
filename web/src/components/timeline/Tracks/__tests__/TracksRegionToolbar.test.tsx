/**
 * TracksRegion toolbar and lane affordances:
 *   - the empty-sequence hint shows until a clip exists, without taking drops
 *   - the track-height separator resizes from the keyboard
 *
 * Store state is seeded AFTER render so `getState()` routes to the mounted
 * provider's instance.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, it, expect, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { ThemeProvider } from "@mui/material/styles";
import { makeClip } from "@nodetool-ai/timeline";

import mockTheme from "../../../../__mocks__/themeMock";
import { TracksRegion } from "@nodetool-ai/timeline-editor/tracks";
import {
  TimelineProvider,
  getTimelineTemporal
} from "../../../../editor_host/timeline/TimelineInstance";
import { useTimelineStore } from "../../../../editor_host/timeline/TimelineStore";

jest.mock("../../../../lib/rest-fetch", () => ({
  restFetch: jest.fn()
}));

const renderRegion = (onGenerate?: () => void) =>
  render(
    <ThemeProvider theme={mockTheme}>
      <TimelineProvider>
        <TracksRegion heightPx={400} onGenerate={onGenerate} />
      </TimelineProvider>
    </ThemeProvider>
  );

const resetDoc = () => {
  act(() => {
    useTimelineStore.getState().reset();
    getTimelineTemporal().clear();
  });
};

describe("TracksRegion toolbar Generate button", () => {
  it("opens the Generate dialog", () => {
    const onGenerate = jest.fn();
    renderRegion(onGenerate);
    fireEvent.click(screen.getByTestId("timeline-generate"));
    expect(onGenerate).toHaveBeenCalledTimes(1);
  });

  it("offers no Generate button without a handler", () => {
    renderRegion();
    expect(screen.queryByTestId("timeline-generate")).not.toBeInTheDocument();
  });
});

describe("TracksRegion empty-sequence hint", () => {
  it("shows guidance until a clip exists and never takes pointer events", () => {
    renderRegion();
    resetDoc();

    const hint = screen.getByTestId("tracks-empty-hint");
    expect(hint).toHaveTextContent(
      "Drag media here from the Library, or add a track to start."
    );
    expect(hint).toHaveClass("nt-timeline-tracks-empty-hint");
    const css = fs.readFileSync(
      path.resolve(
        __dirname,
        "../../../../../../packages/timeline-editor/src/styles/tracksCore.css"
      ),
      "utf8"
    );
    expect(css).toMatch(
      /\.nt-timeline-tracks-empty-hint\s*\{[^}]*pointer-events:\s*none;/
    );

    act(() => {
      useTimelineStore
        .getState()
        .addClips([
          makeClip({ trackId: "t1", name: "a", startMs: 0, durationMs: 1000 })
        ]);
    });
    expect(screen.queryByTestId("tracks-empty-hint")).not.toBeInTheDocument();
  });
});

describe("TrackHeader height separator", () => {
  it("is focusable, steps the height with the arrow keys and clamps", () => {
    renderRegion();
    resetDoc();
    act(() => {
      useTimelineStore.getState().addTrack("video", "Video 1");
    });
    const track = useTimelineStore.getState().tracks[0];
    const before = track.heightPx ?? 64;
    expect(before).toBe(64);

    const separator = screen.getByTestId(`track-resize-${track.id}`);
    expect(separator).toHaveAttribute("tabindex", "0");
    expect(separator).toHaveAttribute("aria-valuenow", String(before));

    act(() => {
      fireEvent.keyDown(separator, { key: "ArrowDown" });
    });
    expect(useTimelineStore.getState().tracks[0].heightPx).toBe(before + 8);

    act(() => {
      fireEvent.keyDown(separator, { key: "ArrowUp", shiftKey: true });
    });
    expect(useTimelineStore.getState().tracks[0].heightPx).toBe(40);

    act(() => {
      fireEvent.keyDown(separator, { key: "ArrowUp", shiftKey: true });
    });
    // 40 - 32 clamps at the 24px minimum.
    expect(useTimelineStore.getState().tracks[0].heightPx).toBe(24);
  });
});
