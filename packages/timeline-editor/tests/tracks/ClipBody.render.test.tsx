// @vitest-environment jsdom
import fs from "node:fs";
import path from "node:path";
import "@testing-library/jest-dom/vitest";
import { describe, it, expect, beforeEach, vi, afterEach } from "vitest";
/**
 * ClipBody rendering: fade ramps, the incoming-transition wedge, the
 * trim-aware filmstrip's beyond-source stripes, and trim-handle visibility.
 * Mounts the body directly with a plain clip and vi.fn() handlers.
 */

import { cleanup, screen } from "@testing-library/react";
import { renderTimeline as render } from "./_helpers.js";
import { ThemeProvider } from "@mui/material/styles";
import type { TimelineClip } from "@nodetool-ai/timeline";

import { ThemeNodetool as mockTheme } from "@nodetool-ai/ui";
import type { ClipThumbnail } from "../../src/components/Tracks/clipThumbnails.js";

let mockThumbnails: ClipThumbnail[] | null = null;
vi.mock("../../src/components/Tracks/useClipThumbnails.js", () => ({
  useClipThumbnails: () => mockThumbnails
}));
vi.mock("../../src/components/Tracks/useAudioPeaks.js", () => ({
  useAudioPeaks: () => ({ peaks: null, durationMs: null })
}));
vi.mock("../../src/components/Tracks/useAssetUrl.js", () => ({
  useAssetUrl: (id: string | undefined) => (id ? `blob:${id}` : undefined)
}));

import { ClipBody, CLIP_STATUS_MAP, clipTrimHandleMetrics } from "../../src/components/Tracks/ClipBody.js";
import { CLIP_NAME_BAR_PX } from "../../src/components/Tracks/automation/automationLayout.js";

const makeClip = (overrides: Partial<TimelineClip> = {}): TimelineClip => ({
  id: "c1",
  trackId: "t1",
  name: "Shot",
  startMs: 0,
  durationMs: 4000,
  mediaType: "video",
  sourceType: "imported",
  status: "draft",
  locked: false,
  versions: [],
  ...overrides
});

const renderBody = (
  clip: TimelineClip,
  props: { widthPx?: number; isSelected?: boolean; fade?: boolean } = {}
) =>
  render(
    <ThemeProvider theme={mockTheme}>
      <ClipBody
        clip={clip}
        leftPx={0}
        widthPx={props.widthPx ?? 400}
        msPerPx={10}
        isSelected={props.isSelected ?? false}
        derivedStatus="draft"
        statusInfo={CLIP_STATUS_MAP.draft}
        handleDragPointerDown={vi.fn()}
        handleClick={vi.fn()}
        handleDoubleClick={vi.fn()}
        handleKeyDown={vi.fn()}
        handleContextMenu={vi.fn()}
        handleTrimStartPointerDown={vi.fn()}
        handleTrimStartPointerMove={vi.fn()}
        handleTrimEndPointerDown={vi.fn()}
        handleTrimEndPointerMove={vi.fn()}
        handleTrimPointerEnd={vi.fn()}
        bodyCursor={undefined}
        selectedEdge={null}
        handleTransitionPointerDown={vi.fn()}
        handleTransitionPointerMove={vi.fn()}
        handleTransitionPointerEnd={vi.fn()}
        keyframeTimesMs={[]}
        onKeyframeClick={vi.fn()}
        onKeyframeMove={vi.fn()}
        interactionLocked={false}
        trackIndex={0}
        fade={
          props.fade
            ? {
                onFadePointerDown: vi.fn(),
                onFadePointerMove: vi.fn(),
                onFadePointerEnd: vi.fn(),
                onFadeContextMenu: vi.fn(),
                onFadeKeyDown: vi.fn()
              }
            : undefined
        }
      />
    </ThemeProvider>
  );

beforeEach(() => {
  mockThumbnails = null;
});

describe("ClipBody label", () => {
  it("shows a text clip's words, not its default name", () => {
    renderBody(
      makeClip({
        name: "Text",
        mediaType: "text",
        textStyle: { text: "Late ride home", fontSizePx: 96, color: "#FFFFFF" }
      })
    );
    expect(screen.getByText("Late ride home")).toBeInTheDocument();
    expect(screen.queryByText("Text")).not.toBeInTheDocument();
  });
});

describe("ClipBody fades and transitions", () => {
  it("draws fade ramps sized to the fade durations", () => {
    renderBody(makeClip({ fadeInMs: 500, fadeOutMs: 1000 }));
    expect(screen.getByTestId("clip-fade-in-c1")).toHaveStyle({
      width: "50px"
    });
    expect(screen.getByTestId("clip-fade-out-c1")).toHaveStyle({
      width: "100px"
    });
  });

  it("draws nothing when the clip has no fades or transition", () => {
    renderBody(makeClip());
    expect(screen.queryByTestId("clip-fade-in-c1")).toBeNull();
    expect(screen.queryByTestId("clip-fade-out-c1")).toBeNull();
    expect(screen.queryByTestId("clip-transition-in-c1")).toBeNull();
  });

  it("skips fades on media that cannot fade", () => {
    renderBody(makeClip({ mediaType: "text", fadeInMs: 500 }));
    expect(screen.queryByTestId("clip-fade-in-c1")).toBeNull();
  });

  it("skips fades on media that draws but makes no sound", () => {
    // A fade is an audio envelope: the compositor draws nothing from it, so a
    // ramp over a still or an overlay would promise something it cannot do.
    renderBody(makeClip({ mediaType: "image", fadeInMs: 500 }));
    expect(screen.queryByTestId("clip-fade-in-c1")).toBeNull();
    renderBody(makeClip({ mediaType: "overlay", fadeInMs: 500 }));
    expect(screen.queryByTestId("clip-fade-in-c1")).toBeNull();
  });

  it("draws a fade ramp along the shape the clip authored", () => {
    renderBody(makeClip({ fadeInMs: 500, fadeInShape: "sCurve" }));
    expect(screen.getByTestId("clip-fade-in-c1")).toHaveAttribute(
      "data-fade-shape",
      "sCurve"
    );
  });

  it("draws the incoming transition with its type when wide enough", () => {
    renderBody(
      makeClip({ transitionIn: { type: "crossfade", durationMs: 800 } })
    );
    const wedge = screen.getByTestId("clip-transition-in-c1");
    expect(wedge).toHaveStyle({ width: "80px" });
    expect(wedge).toHaveTextContent("crossfade");
  });

  it("drops the transition label on a narrow wedge", () => {
    renderBody(makeClip({ transitionIn: { type: "wipe", durationMs: 300 } }));
    const wedge = screen.getByTestId("clip-transition-in-c1");
    expect(wedge).toHaveStyle({ width: "30px" });
    expect(wedge).toHaveTextContent("");
  });
});

describe("ClipBody filmstrip", () => {
  const thumbnails: ClipThumbnail[] = Array.from({ length: 24 }, (_, k) => ({
    time: k,
    dataUrl: `frame-${k}`
  }));

  it("starts the strip at the trimmed in-point", () => {
    mockThumbnails = thumbnails;
    // 2 cells over source [10 s, 12 s].
    renderBody(
      makeClip({ currentAssetId: "a", inPointMs: 10_000, durationMs: 2000 }),
      { widthPx: 120 }
    );
    const strip = screen.getByTestId("clip-c1").querySelector(
      "div[style*='background-image']"
    );
    expect(strip).not.toBeNull();
    expect(strip).toHaveStyle({ backgroundImage: "url(frame-10)" });
  });

  it("stripes the part of the clip that runs past the source", () => {
    mockThumbnails = thumbnails;
    // Source ends at ~24 s; the clip shows [20 s, 28 s], half of it past the end.
    renderBody(
      makeClip({ currentAssetId: "a", inPointMs: 20_000, durationMs: 8000 }),
      { widthPx: 400 }
    );
    expect(screen.getByTestId("clip-beyond-source-c1")).toHaveStyle({
      width: "50%"
    });
  });

  it("leaves a clip inside its source unstriped", () => {
    mockThumbnails = thumbnails;
    renderBody(makeClip({ currentAssetId: "a", durationMs: 8000 }), {
      widthPx: 400
    });
    expect(screen.queryByTestId("clip-beyond-source-c1")).toBeNull();
  });
});

describe("ClipBody adjustment clips", () => {
  it("labels the clip with its effect chain", () => {
    renderBody(
      makeClip({
        mediaType: "adjustment",
        name: "Adjustment",
        effects: [
          { id: "e1", type: "color", enabled: true },
          { id: "e2", type: "blur", enabled: true }
        ]
      })
    );
    expect(screen.getByText("Adjustment · color, blur")).toBeTruthy();
  });

  it("falls back to the clip name when it has no effects yet", () => {
    renderBody(makeClip({ mediaType: "adjustment", name: "Adjustment" }));
    expect(screen.getByText("Adjustment")).toBeTruthy();
  });

  it("skips fades — it has no audible or visible signal of its own", () => {
    renderBody(
      makeClip({ mediaType: "adjustment", fadeInMs: 500, fadeOutMs: 500 })
    );
    expect(screen.queryByTestId("clip-fade-in-c1")).toBeNull();
    expect(screen.queryByTestId("clip-fade-out-c1")).toBeNull();
  });

  it("draws no filmstrip, image fill or waveform", () => {
    // useClipThumbnails/useAudioPeaks are mocked to a fixed value regardless
    // of the URL passed in; what matters here is that an adjustment clip
    // never computes a video/image/audio URL in the first place (its
    // currentAssetId is never read), so nothing renders from it.
    renderBody(makeClip({ mediaType: "adjustment", currentAssetId: "a" }));
    expect(
      screen
        .getByTestId("clip-c1")
        .querySelector("div[style*='background-image']")
    ).toBeNull();
    expect(screen.queryByTestId("clip-beyond-source-c1")).toBeNull();
  });
});

describe("ClipBody trim handles", () => {
  it("keeps both grips on a wide clip", () => {
    renderBody(makeClip(), { widthPx: 120 });
    expect(screen.getByTestId("clip-trim-start-c1")).not.toHaveStyle({
      display: "none"
    });
    expect(screen.getByTestId("clip-trim-end-c1")).not.toHaveStyle({
      display: "none"
    });
  });

  it("removes both grips from a clip too narrow to host them", () => {
    renderBody(makeClip(), { widthPx: 12 });
    const start = screen.getByTestId("clip-trim-start-c1");
    const end = screen.getByTestId("clip-trim-end-c1");
    expect(start).toHaveStyle({ display: "none", pointerEvents: "none" });
    expect(end).toHaveStyle({ display: "none", pointerEvents: "none" });
  });

  it.each([
    { widthPx: 23, visible: false, hitWidthPx: 8 },
    { widthPx: 30, visible: true, hitWidthPx: 9 },
    { widthPx: 44, visible: true, hitWidthPx: 16 },
    { widthPx: 60, visible: true, hitWidthPx: 22 }
  ])(
    "keeps a central body target between coarse trim areas at $widthPx px",
    ({ widthPx, visible, hitWidthPx }) => {
      const metrics = clipTrimHandleMetrics(widthPx);
      expect(metrics).toEqual({ visible, touchHitWidthPx: hitWidthPx });
      if (visible) {
        expect(widthPx - metrics.touchHitWidthPx * 2).toBeGreaterThanOrEqual(12);
      }
    }
  );

  it("shows the grips on a selected clip and hides them otherwise", () => {
    const css = fs.readFileSync(
      path.resolve(__dirname, "../../src/styles/tracksCore.css"),
      "utf8"
    );
    const { unmount } = renderBody(makeClip(), { isSelected: true });
    expect(screen.getByTestId("clip-trim-start-c1")).toHaveClass(
      "nt-timeline-clip-trim-handle"
    );
    expect(screen.getByTestId("clip-trim-start-c1")).toHaveAttribute(
      "data-visible",
      "true"
    );
    expect(css).toMatch(/\.nt-timeline-clip-trim-handle\[data-visible="true"\]\s*\{[^}]*opacity:\s*1;/);
    unmount();
    renderBody(makeClip(), { isSelected: false });
    expect(screen.getByTestId("clip-trim-start-c1")).not.toHaveAttribute(
      "data-visible"
    );
    expect(css).toMatch(/\.nt-timeline-clip-trim-handle\s*\{[^}]*opacity:\s*0;/);
  });
});

describe("ClipBody fade grips", () => {
  it("keeps the fade-in grip below the name bar so it never covers the name", () => {
    const css = fs.readFileSync(
      path.resolve(__dirname, "../../src/styles/tracksCore.css"),
      "utf8"
    );
    renderBody(makeClip({ name: "Bass Loop", mediaType: "audio" }), { fade: true });
    expect(screen.getByTestId("clip-fade-handle-in-c1")).toHaveClass(
      "nt-timeline-clip-fade-handle"
    );
    expect(css).toMatch(
      new RegExp(`\\.nt-timeline-clip-fade-handle\\s*\\{[^}]*top:\\s*${CLIP_NAME_BAR_PX}px;`)
    );
  });
});

afterEach(cleanup);
