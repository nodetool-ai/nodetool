/** F43: a failed conversion shows an error banner instead of a silent rejection. */

import { ThemeRoot } from "@nodetool-ai/ui";
import React from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { TimelineProvider, createTimelineInstance } from "../../../../editor_host/timeline/TimelineInstance";
import { PatternRegionNotice } from "@nodetool-ai/timeline-editor/midi";


it("shows the op error when Convert to MIDI Region fails (F43)", async () => {
  const user = userEvent.setup();
  render(
    <ThemeRoot>
      <TimelineProvider instance={createTimelineInstance()}>
        <PatternRegionNotice clipId="missing" />
      </TimelineProvider>
    </ThemeRoot>
  );
  await user.click(screen.getByRole("button", { name: /Convert to MIDI/i }));
  expect(await screen.findByTestId("pattern-region-notice-error")).toBeInTheDocument();
});
