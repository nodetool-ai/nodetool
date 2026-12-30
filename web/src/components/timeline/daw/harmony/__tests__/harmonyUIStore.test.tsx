import React from "react";
import { act, renderHook } from "@testing-library/react";
import { makeTrack } from "@nodetool-ai/timeline";
import { createTimelineInstance, TimelineProvider } from "@nodetool-ai/timeline-editor/instance";
import { useHarmonyUIStore } from "@nodetool-ai/timeline-editor/components/daw/harmony/harmonyUIStore";

function openView() {
  const instance = createTimelineInstance();
  instance.doc.setState({
    sequenceId: "song",
    tracks: [makeTrack({ id: "chords", type: "chord", name: "Chords" })]
  });
  const wrapper = ({ children }: React.PropsWithChildren) => (
    <TimelineProvider instance={instance}>{children}</TimelineProvider>
  );
  return () => renderHook(() => useHarmonyUIStore((state) => state), { wrapper });
}

it("shares harmony controls within one view and isolates another view of the same sequence", () => {
  const firstView = openView();
  const lane = firstView();
  const panel = firstView();
  const otherLane = openView()();
  const selection = { trackId: "chords", chordId: "verse" };
  act(() => {
    lane.result.current.selectChord(selection);
    lane.result.current.setSnap("bar");
    lane.result.current.setShowNumerals(true);
  });
  expect(panel.result.current).toMatchObject({
    selectedChord: selection, snap: "bar", showNumerals: true
  });
  expect(otherLane.result.current).toMatchObject({
    selectedChord: null, snap: "beat", showNumerals: false
  });
  lane.unmount();
  expect(firstView().result.current.selectedChord).toEqual(selection);
});
