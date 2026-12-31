/**
 * Monaco 0.55 focuses a `div.native-edit-context` (EditContext API) rather
 * than a textarea. Keys typed there must not reach the timeline shortcuts.
 */
import { ThemeRoot } from "@nodetool-ai/ui";
import { describe, it, expect, jest } from "@jest/globals";
import { act, fireEvent, render } from "@testing-library/react";
import { makeClip } from "@nodetool-ai/timeline";

import { TracksRegion } from "@nodetool-ai/timeline-editor/tracks";
import { TimelineProvider } from "../../../../editor_host/timeline/TimelineInstance";
import { useTimelineStore } from "../../../../editor_host/timeline/TimelineStore";
import { useTimelineUIStore } from "../../../../editor_host/timeline/TimelineUIStore";

jest.mock("../../../../lib/rest-fetch", () => ({
  restFetch: jest.fn()
}));

const setup = () => {
  const result = render(
    <ThemeRoot>
      <TimelineProvider>
        <TracksRegion heightPx={400} />
      </TimelineProvider>
    </ThemeRoot>
  );
  act(() => {
    useTimelineStore.getState().reset();
    useTimelineStore
      .getState()
      .addClips([
        makeClip({ trackId: "t1", name: "a", startMs: 0, durationMs: 1000 })
      ]);
    useTimelineUIStore.getState().setSelection([]);
  });
  const editor = document.createElement("div");
  editor.className = "monaco-editor";
  const editContext = document.createElement("div");
  editContext.className = "native-edit-context";
  editContext.tabIndex = 0;
  editor.appendChild(editContext);
  document.body.appendChild(editor);
  return { ...result, editContext, cleanup: () => editor.remove() };
};

describe("TracksRegion shortcuts while typing in Monaco", () => {
  it("ignores M typed into a Monaco edit context", () => {
    const { editContext, cleanup } = setup();
    act(() => {
      fireEvent.keyDown(editContext, { key: "m" });
    });
    expect(useTimelineStore.getState().markers).toHaveLength(0);
    cleanup();
  });

  it("still handles M outside the editor", () => {
    const { cleanup } = setup();
    act(() => {
      fireEvent.keyDown(window, { key: "m" });
    });
    expect(useTimelineStore.getState().markers).toHaveLength(1);
    cleanup();
  });
});
