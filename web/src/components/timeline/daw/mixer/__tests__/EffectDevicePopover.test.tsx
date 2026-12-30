/**
 * The device popover gives a device view the width it was drawn for. A view
 * lays itself out by container queries and has no intrinsic width, so a
 * `max-content` popover collapsed it to its narrowest control.
 */

import React from "react";
import { render, screen } from "@testing-library/react";
import { ThemeProvider } from "@mui/material/styles";
import type { TrackEffect } from "@nodetool-ai/timeline";

import mockTheme from "../../../../../__mocks__/themeMock";
import {
  TimelineProvider,
  createTimelineInstance
} from "../../../../../editor_host/timeline/TimelineInstance";
import {
  EffectDevicePopover,
  effectParamCount,
  makeFableEffect
} from "@nodetool-ai/timeline-editor/daw";

jest.mock("@nodetool-ai/timeline-editor/components/daw/devices/fxViews", () => ({
  fxView: (key: string) =>
    key.startsWith("fable:") ? () => <div data-testid="device-view" /> : null
}));

function renderPopover(effect: TrackEffect): void {
  const instance = createTimelineInstance();
  instance.doc.setState({ tracks: [], clips: [], master: { volumeDb: 0, effects: [effect] } });
  const anchor = document.createElement("button");
  document.body.appendChild(anchor);
  render(
    <ThemeProvider theme={mockTheme}>
      <TimelineProvider instance={instance}>
        <EffectDevicePopover
          open={{ trackId: null, effectId: effect.id, anchor }}
          onClose={() => undefined}
        />
      </TimelineProvider>
    </ThemeProvider>
  );
}

const paperOf = (element: HTMLElement): HTMLElement => {
  const paper = element.closest(".MuiPopover-paper");
  if (!(paper instanceof HTMLElement)) throw new Error("no popover paper");
  return paper;
};

describe("EffectDevicePopover", () => {
  it("opens a FableSynth device in a window, not a popover (D67)", () => {
    renderPopover({ ...makeFableEffect("ott"), id: "fx-ott" });
    const view = screen.getByTestId("device-view");
    expect(view.closest(".MuiPopover-paper")).toBeNull();
    expect(view.closest(".MuiDialog-root")).not.toBeNull();
  });

  it("opens an effect with more than 3 parameters in a window", () => {
    renderPopover({ id: "fx-comp", type: "compressor", enabled: true, thresholdDb: -24, ratio: 4, attackMs: 3, releaseMs: 250, kneeDb: 30 } as TrackEffect);
    expect(screen.queryByRole("heading", { name: "Compressor" })?.closest(".MuiPopover-paper") ?? null).toBeNull();
    expect(document.querySelector(".MuiDialog-root")).not.toBeNull();
  });

  it("keeps a built-in effect's editor at its natural width", () => {
    renderPopover({ id: "fx-gain", type: "gain", enabled: true, gainDb: 0 } as TrackEffect);
    const paper = paperOf(screen.getByRole("heading", { name: "Gain" }));
    const popoverRoot = paper.closest(".nt-timeline-effect-popover");
    expect(popoverRoot).toBeInstanceOf(HTMLElement);
    expect((popoverRoot as HTMLElement).style.getPropertyValue("--nt-timeline-effect-width")).toBe("max-content");
  });

  it("counts the parameters an insert's editor shows", () => {
    expect(effectParamCount({ id: "g", type: "gain", enabled: true, gainDb: 0 })).toBe(1);
    expect(effectParamCount({ id: "f", type: "filter", enabled: true, mode: "lowpass", frequency: 1000, q: 1 })).toBe(3);
    expect(effectParamCount({ id: "c", type: "compressor", enabled: true, thresholdDb: -24, ratio: 4, attackMs: 3, releaseMs: 250, kneeDb: 30 })).toBe(5);
  });
});
