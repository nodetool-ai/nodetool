/**
 * TracksRegion script gating — the ScriptLane and its header render only when
 * the sequence has the script feature enabled (scriptEnabled). Toggling the
 * flag off hides both without touching tracks/clips.
 */

import { ThemeRoot } from "@nodetool-ai/ui";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { WebTimelineTestProvider } from "../../../../test-utils/WebTimelineTestProvider";
import { TracksRegion } from "@nodetool-ai/timeline-editor/tracks";
import { useTimelineStore } from "../../../../editor_host/timeline/TimelineStore";

const renderRegion = () =>
  render(
    <ThemeRoot>
      <WebTimelineTestProvider>
        <TracksRegion heightPx={400} />
      </WebTimelineTestProvider>
    </ThemeRoot>
  );

describe("TracksRegion script gating", () => {
  it("hides ScriptLane and header when scriptEnabled is false", async () => {
    renderRegion();
    act(() => {
      useTimelineStore.getState().setScriptEnabled(false);
    });

    expect(screen.queryByTestId("script-lane")).toBeNull();
    expect(screen.queryByLabelText("Script lane")).toBeNull();
    // T6: Script toggle now lives in the View dropdown.
    await userEvent.click(screen.getByTestId("timeline-view-menu"));
    expect(
      await screen.findByRole("menuitemcheckbox", { name: /add script/i })
    ).toBeInTheDocument();
  });

  it("shows ScriptLane and header when scriptEnabled is true", async () => {
    renderRegion();
    act(() => {
      useTimelineStore.getState().setScriptEnabled(true);
    });

    expect(screen.getByTestId("script-lane")).toBeInTheDocument();
    expect(screen.getByLabelText("Script lane")).toBeInTheDocument();
    await userEvent.click(screen.getByTestId("timeline-view-menu"));
    expect(
      await screen.findByRole("menuitemcheckbox", { name: /remove script/i })
    ).toBeInTheDocument();
  });
});
