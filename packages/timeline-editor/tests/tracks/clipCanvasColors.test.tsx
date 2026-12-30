// @vitest-environment jsdom
import { cleanup } from "@testing-library/react";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
/**
 * The midi note bars and the audio waveform paint on a canvas, and canvas 2D
 * silently ignores a `var(--…)` fillStyle — under nodetool's `cssVariables`
 * theme `theme.vars.palette.X` is exactly that, so the bars came out black.
 * The theme here mirrors that: `vars` carries CSS-variable strings and
 * `colorSchemes` the plain values, and the recorded fillStyles must be plain.
 */

import { renderTimeline as render } from "./_helpers.js";
import { ThemeProvider } from "@mui/material/styles";
import type { Theme } from "@mui/material/styles";
import type { TimelineClip } from "@nodetool-ai/timeline";

import { ThemeNodetool as mockTheme } from "@nodetool-ai/ui";

vi.mock("../../src/components/Tracks/useClipThumbnails.js", () => ({
  useClipThumbnails: () => null
}));
vi.mock("../../src/components/Tracks/useAudioPeaks.js", () => ({
  useAudioPeaks: () => ({
    peaks: new Float32Array([0.2, 0.8, 0.5, 0.9]),
    durationMs: 4000
  })
}));
vi.mock("../../src/components/Tracks/useAssetUrl.js", () => ({
  useAssetUrl: (id: string | undefined) => (id ? `blob:${id}` : undefined)
}));

import { ClipBody, CLIP_STATUS_MAP } from "../../src/components/Tracks/ClipBody.js";
import { MidiNotesCanvas } from "../../src/components/Tracks/MidiNotesCanvas.js";

const PRIMARY = "#77b4e6";
const SUCCESS = "#4caf50";

const cssVarTheme = ((): Theme => {
  const base = mockTheme as unknown as Record<string, unknown> & {
    vars: { palette: Record<string, unknown> };
  };
  const palette = {
    primary: { main: PRIMARY },
    success: { main: SUCCESS }
  };
  return {
    ...base,
    vars: {
      ...(base.vars ?? {}),
      palette: {
        ...(base.vars?.palette ?? {}),
        primary: {
          ...(base.vars?.palette?.primary as object ?? {}),
          main: "var(--palette-primary-main)"
        },
        success: {
          ...(base.vars?.palette?.success as object ?? {}),
          main: "var(--palette-success-main)"
        }
      }
    },
    colorSchemes: { dark: { palette }, light: { palette } }
  } as unknown as Theme;
})();

let fillStyles: string[] = [];
let getContextSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  fillStyles = [];
  const ctx = {
    scale: vi.fn(),
    clearRect: vi.fn(),
    fillRect: vi.fn(),
    globalAlpha: 1,
    set fillStyle(value: string) {
      fillStyles.push(value);
    },
    get fillStyle(): string {
      return fillStyles[fillStyles.length - 1] ?? "";
    }
  };
  getContextSpy = vi
    .spyOn(HTMLCanvasElement.prototype, "getContext")
    .mockImplementation((() => ctx) as unknown as HTMLCanvasElement["getContext"]);
  vi
    .spyOn(window, "requestAnimationFrame")
    .mockImplementation((cb: FrameRequestCallback) => {
      cb(0);
      return 1;
    });
});

afterEach(() => {
  getContextSpy.mockRestore();
  vi.restoreAllMocks();
});

const makeClip = (overrides: Partial<TimelineClip>): TimelineClip => ({
  id: "c1",
  trackId: "t1",
  name: "Clip",
  startMs: 0,
  durationMs: 4000,
  mediaType: "audio",
  sourceType: "imported",
  status: "draft",
  locked: false,
  versions: [],
  ...overrides
});

describe("clip canvases resolve theme colours to plain values", () => {
  it("draws midi notes in the colour it is given", () => {
    render(
      <ThemeProvider theme={cssVarTheme}>
        <MidiNotesCanvas
          notes={[
            { id: "n1", pitch: 60, startTick: 0, durationTick: 960, velocity: 100 },
            { id: "n2", pitch: 64, startTick: 960, durationTick: 960, velocity: 100 }
          ]}
          inPointMs={0}
          durationMs={4000}
          bpm={120}
          widthPx={400}
          color={PRIMARY}
        />
      </ThemeProvider>
    );
    expect(fillStyles).toEqual([PRIMARY]);
  });

  it("draws the audio waveform in the success colour, not a CSS variable", () => {
    render(
      <ThemeProvider theme={cssVarTheme}>
        <ClipBody
          clip={makeClip({ currentAssetId: "a1" })}
          leftPx={0}
          widthPx={400}
          msPerPx={10}
          isSelected={false}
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
        />
      </ThemeProvider>
    );
    expect(fillStyles).toContain(SUCCESS);
    expect(fillStyles.some((s) => s.startsWith("var("))).toBe(false);
  });
});

afterEach(cleanup);
