/**
 * Round 4 hover overlap: the hover buttons of a short row and of a subrow
 * header cover only the flexible name area, never the right-end controls.
 */

import React from "react";
import { act, fireEvent, screen, within } from "@testing-library/react";

import { setup } from "../../../../test-utils/stepSequencerHarness";

jest.mock("../../preview/audition", () => ({
  playAuditionNote: jest.fn(() => Promise.resolve()),
  AUDITION_NOTE_MS: 600,
  AUDITION_DEFAULT_PITCH: 60
}));
jest.mock("../../../../hooks/timeline/useTimelineAgentBridge", () => ({
  createBrowserStepPatternLibrary: () => ({ list: async () => [], save: async () => ({ id: "u1" }) })
}));

/** The hover buttons sit in a box that holds none of the header's right-end controls. */
function expectContained(inline: HTMLElement, rightEnd: HTMLElement): void {
  const box = inline.parentElement!;
  expect(box.contains(rightEnd)).toBe(false);
  expect(box).toHaveStyle({ position: "relative" });
}

it("keeps the hover buttons off the right end of a short row and a subrow header", () => {
  setup([{ id: "kick", assignment: { type: "note" as const, pitch: 36 }, subrows: ["velocity"], subrowsExpanded: true } as never]);
  const zoom = screen.getByRole("slider", { name: /Vertical zoom/i });
  act(() => {
    zoom.focus();
  });
  fireEvent.keyDown(zoom, { key: "Home" });
  const header = screen.getByTestId("row-header-kick");
  expect(parseFloat(header.style.height)).toBeLessThan(56);
  const more = within(header).getByRole("button", { name: /Row actions/i });
  expectContained(screen.getByTestId("row-inline-kick"), more);
  const sub = screen.getByTestId("subrow-header-kick-velocity");
  const subMore = within(sub).getByRole("button", { name: /Subrow actions/i });
  expectContained(screen.getByTestId("row-inline-kick-velocity"), subMore);
});
