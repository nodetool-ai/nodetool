/**
 * The inspector's instrument tab shows the device view registered for the
 * track's instrument, in place of the built-in editor.
 */
import React from "react";
import { act, render, screen } from "@testing-library/react";
import { ThemeProvider } from "@mui/material/styles";
import type { MidiInstrument } from "@nodetool-ai/timeline";
import { findInstrumentPreset } from "@nodetool-ai/timeline";

import mockTheme from "../../../../__mocks__/themeMock";
import { useTimelineStore } from "../../../../editor_host/timeline/TimelineStore";
import { TrackInstrumentPanel } from "../../../../editor_host/timeline/components/Tracks/TrackInstrumentPanel";

jest.mock("../../../../editor_host/timeline/components/preview/audition", () => ({
  playAuditionNote: jest.fn(async () => undefined),
  AUDITION_NOTE_MS: 600,
  AUDITION_DEFAULT_PITCH: 60
}));
jest.mock("@nodetool-ai/timeline-editor/daw", () => {
  const actual = jest.requireActual<typeof import("@nodetool-ai/timeline-editor/daw")>(
    "@nodetool-ai/timeline-editor/daw"
  );
  const { lazy } = jest.requireActual<typeof import("react")>("react");
  const { createElement } = jest.requireActual<typeof import("react")>("react");
  const WavetableView = lazy(async () => ({
    default: ({ trackId }: { trackId: string }) =>
      createElement("div", { "data-testid": "wt1-device-view" }, trackId)
  }));
  return {
    ...actual,
    instrumentView: (type: string | undefined) => (type === "wavetable" ? WavetableView : null),
    fxView: () => null
  };
});

it("renders the registered device view for the track's instrument", async () => {
  const preset = findInstrumentPreset("wt1-bloom-pad");
  if (preset?.instrument.type !== "wavetable") throw new Error("WT-1 preset missing");
  act(() => {
    useTimelineStore.getState().addTrack("midi", "Keys");
  });
  const track = useTimelineStore.getState().tracks.find((t) => t.type === "midi")!;
  act(() => useTimelineStore.getState().setTrackInstrument(track.id, preset.instrument));

  render(
    <ThemeProvider theme={mockTheme}>
      <TrackInstrumentPanel trackId={track.id} />
    </ThemeProvider>
  );
  expect(await screen.findByTestId("wt1-device-view")).toHaveTextContent(track.id);
  // The preset picker stays above the device.
  expect(screen.getByLabelText("Instrument preset")).toBeInTheDocument();
});

it.each(["modal", "juce", "future-instrument"])("keeps %s safe when no web editor exists", type => {
  act(() => useTimelineStore.getState().addTrack("midi", "Modal"));
  const track = useTimelineStore.getState().tracks.find(t => t.name === "Modal");
  if (!track) throw new Error("Track missing");
  // Server documents can contain native instruments outside the web voice union.
  const instrument = { type, device: "prophetx", state: "", gainDb: 0 } as unknown as MidiInstrument;
  act(() => useTimelineStore.getState().setTrackInstrument(track.id, instrument));
  render(<ThemeProvider theme={mockTheme}><TrackInstrumentPanel trackId={track.id} /></ThemeProvider>);
  if (type !== "modal") {
    expect(screen.getByText("prophetx")).toBeInTheDocument();
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  }
  expect(screen.queryByTestId("fablesynth-editor")).not.toBeInTheDocument();
  // Web plays these as silence, so the panel says where they play (G13).
  expect(screen.getByText(/Plays only in the desktop timeline/)).toBeInTheDocument();
  expect(useTimelineStore.getState().tracks.find(t => t.id === track.id)?.instrument).toEqual(instrument);
});
