import fs from "node:fs";
import path from "node:path";
import { fireEvent, render, screen } from "@testing-library/react";
import { ThemeProvider } from "@mui/material/styles";

import mockTheme from "../../../../__mocks__/themeMock";
import {
  TimelineProvider
} from "../../../../editor_host/timeline/TimelineInstance";
import { useTimelineUIStore } from "../../../../editor_host/timeline/TimelineUIStore";
import { TimelineZoomControls } from "@nodetool-ai/timeline-editor/tracks";

const theme = {
  ...mockTheme,
  spacing: ((...factors: number[]) =>
    factors.map((factor) => `${factor * 4}px`).join(" ")) as typeof mockTheme.spacing
};

const renderControls = (compact: boolean) =>
  render(
    <ThemeProvider theme={theme}>
      <TimelineProvider>
        <TimelineZoomControls compact={compact} onZoomToFit={() => undefined} />
      </TimelineProvider>
    </ThemeProvider>
  );

it("keeps the zoom slider and step buttons aligned at the production theme size", () => {
  renderControls(false);
  const css = fs.readFileSync(
    path.resolve(__dirname, "../../../../../../packages/timeline-editor/src/styles/tracksOverlays.css"),
    "utf8"
  );
  expect(screen.getByRole("button", { name: "Zoom out timeline" })).toHaveClass(
    "nt-timeline-zoom-step-btn"
  );
  expect(css).toMatch(
    /\.nt-timeline-zoom-step-btn\s*\{[^}]*width:\s*var\(--nt-control-height-xs\);[^}]*height:\s*var\(--nt-control-height-xs\);/
  );
  expect(
    screen.getByRole("slider", { name: "Horizontal zoom" }).closest(".MuiSlider-root")
  ).toHaveClass("nt-timeline-zoom-slider");
  expect(css).toMatch(
    /\.nt-timeline-zoom-slider\s*\{[^}]*height:\s*var\(--nt-control-height-xs\);[^}]*margin:\s*0;/
  );
});

it("keeps the step buttons and drops the slider in a narrow toolbar", () => {
  renderControls(true);
  expect(screen.queryByRole("slider", { name: "Horizontal zoom" })).toBeNull();
  const before = useTimelineUIStore.getState().msPerPx;
  fireEvent.click(screen.getByRole("button", { name: "Zoom in timeline" }));
  expect(useTimelineUIStore.getState().msPerPx).toBeLessThan(before);
  expect(screen.getByRole("button", { name: "Zoom to fit" })).toBeInTheDocument();
});
