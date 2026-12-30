/**
 * @jest-environment jsdom
 */
import React from "react";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";
import mockTheme from "../../../__mocks__/themeMock";
import { TimelineProvider } from "../../../editor_host/timeline/TimelineInstance";
import { useSettingsStore } from "../../../stores/SettingsStore";
import { useTimelineUIStore } from "../../../editor_host/timeline/TimelineUIStore";
import { ToolToggle } from "@nodetool-ai/timeline-editor/views/ToolToggle";

const renderToggle = () =>
  render(
    <ThemeProvider theme={mockTheme}>
      <TimelineProvider>
        <ToolToggle />
      </TimelineProvider>
    </ThemeProvider>
  );

describe("ToolToggle (T6 simplified tracks toolbar)", () => {
  afterEach(() => {
    act(() =>
      useSettingsStore.getState().updateSettings({ timelineKeyboardPreset: "premiere" })
    );
  });

  it("shows primary tools (Select, Cut, Hand), More tools dropdown, Snap, Drop mode dropdown and View dropdown", () => {
    renderToggle();
    expect(screen.getByRole("button", { name: "Select" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cut" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Hand" })).toBeInTheDocument();
    expect(screen.getByTestId("timeline-more-tools")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Snap" })).toBeInTheDocument();
    expect(screen.getByTestId("timeline-drop-mode")).toBeInTheDocument();
    expect(screen.getByTestId("timeline-view-menu")).toBeInTheDocument();
    // Grid division is hidden in video timecode mode.
    expect(screen.queryByRole("combobox", { name: "Grid division" })).not.toBeInTheDocument();
  });

  it("switches drop mode from the Overwrite dropdown menu", async () => {
    renderToggle();
    const trigger = screen.getByTestId("timeline-drop-mode");
    expect(trigger).toHaveTextContent("Overwrite");

    await userEvent.click(trigger);
    await userEvent.click(await screen.findByRole("menuitemradio", { name: "Insert" }));
    expect(useTimelineUIStore.getState().dropMode).toBe("insert");
    expect(trigger).toHaveTextContent("Insert");

    await userEvent.click(trigger);
    await userEvent.click(await screen.findByRole("menuitemradio", { name: "Overlap" }));
    expect(useTimelineUIStore.getState().dropMode).toBe("overlap");
    expect(trigger).toHaveTextContent("Overlap");
  });

  it("picks secondary tools and toggles Ripple mode from More tools", async () => {
    renderToggle();
    await userEvent.click(screen.getByTestId("timeline-more-tools"));
    await userEvent.click(await screen.findByRole("menuitemradio", { name: /Rolling edit/i }));
    expect(useTimelineUIStore.getState().activeTool).toBe("roll");

    await userEvent.click(screen.getByTestId("timeline-more-tools"));
    await userEvent.click(await screen.findByRole("menuitemcheckbox", { name: /Ripple edit/i }));
    expect(useTimelineUIStore.getState().rippleMode).toBe(true);
  });

  it("toggles View options and shows Grid division only in bars mode", async () => {
    renderToggle();
    await userEvent.click(screen.getByTestId("timeline-view-menu"));
    await userEvent.click(await screen.findByRole("menuitemcheckbox", { name: "Show automation" }));
    expect(useTimelineUIStore.getState().showAutomation).toBe(true);

    await userEvent.click(await screen.findByRole("menuitemcheckbox", { name: "Bars ruler" }));
    expect(useTimelineUIStore.getState().rulerMode).toBe("bars");
    expect(screen.getByRole("combobox", { name: "Grid division" })).toBeInTheDocument();
  });

  it("shows the active layout's tool key in the tooltip", async () => {
    act(() =>
      useSettingsStore.getState().updateSettings({ timelineKeyboardPreset: "fcp" })
    );
    renderToggle();
    await userEvent.hover(screen.getByRole("button", { name: "Select" }));
    expect(await screen.findByText("Select (A)")).toBeInTheDocument();
  });
});
