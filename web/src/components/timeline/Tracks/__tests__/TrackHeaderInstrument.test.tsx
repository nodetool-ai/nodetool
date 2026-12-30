/**
 * The instrument picker on a midi track header.
 *
 * The audition is mocked: jsdom has no Web Audio, and what matters here is
 * that picking a voice writes the track and that the editor panel opens on the
 * Edit toggle — the sound itself is `preview/audition.ts`'s own test.
 */
import { describe, it, expect, jest, beforeEach } from "@jest/globals";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";

import { findInstrumentPreset } from "@nodetool-ai/timeline";
import { DEFAULT_TIMELINE_INSTRUMENT } from "@nodetool-ai/timeline-editor/stores";

import mockTheme from "../../../../__mocks__/themeMock";
import { TimelineInstrumentsPanel } from "../../../../editor_host/timeline/components/TimelineInstrumentsPanel";
import { useTimelineUIStore } from "../../../../editor_host/timeline/TimelineUIStore";
import { TracksRegion } from "@nodetool-ai/timeline-editor/tracks";
import { TimelineProvider } from "../../../../editor_host/timeline/TimelineInstance";
import { useTimelineStore } from "../../../../editor_host/timeline/TimelineStore";
import { maxTrackHeaderWidthForViewport } from "../../../../editor_host/timeline/TimelineUIStore";

// These drive the built-in instrument editor, which the panel shows when no
// device view is registered for the instrument.
jest.mock("@nodetool-ai/timeline-editor/daw", () => ({
  ...jest.requireActual<typeof import("@nodetool-ai/timeline-editor/daw")>(
    "@nodetool-ai/timeline-editor/daw"
  ),
  instrumentView: () => null,
  fxView: () => null
}));

jest.mock("../../../../editor_host/timeline/components/preview/audition", () => ({
  playAuditionNote: jest.fn(async () => undefined),
  AUDITION_NOTE_MS: 600,
  AUDITION_DEFAULT_PITCH: 60
}));

import { playAuditionNote } from "../../../../editor_host/timeline/components/preview/audition";

function InstrumentDock() {
  const tab = useTimelineUIStore(s => s.panelTab);
  return tab === "instrument" ? <aside data-testid="instrument-dock"><TimelineInstrumentsPanel /></aside> : null;
}
const renderRegion = () =>
  render(
    <ThemeProvider theme={mockTheme}>
      <TimelineProvider>
        <TracksRegion heightPx={400} /><InstrumentDock />
      </TimelineProvider>
    </ThemeProvider>
  );

/** The header's selects — the toolbar has a combobox of its own. */
const instrumentSelect = () =>
  screen.getByRole("combobox", { name: /instrument for bass/i });
const presetSelect = () =>
  screen.getByRole("combobox", { name: /preset for bass/i });
/** MUI pads an empty select with a zero-width space. */
const shownValue = (select: HTMLElement) =>
  (select.textContent ?? "").replace(/\u200b/g, "").trim();

function seedMidiTrack(): string {
  act(() => {
    const s = useTimelineStore.getState();
    s.reset();
    s.addTrack("midi", "Bass");
    // Widen header past TRACK_HEADER_FULL_CONTROLS_PX so inline selects render.
    useTimelineUIStore.getState().setTrackHeaderWidthPx(280);
  });
  return useTimelineStore.getState().tracks[0].id;
}

beforeEach(() => {
  jest.clearAllMocks();
  useTimelineUIStore.setState({panelTab: "inspector", expandedInstrumentTrackId: null, instrumentKeyboards: {}});
});

describe("TrackHeader — midi instrument", () => {
  it("reserves lane space when calculating the maximum header width", () => {
    expect(maxTrackHeaderWidthForViewport(600)).toBe(360);
    expect(maxTrackHeaderWidthForViewport(1200)).toBe(480);
    expect(maxTrackHeaderWidthForViewport(300)).toBe(148);
  });

  it("resizes the track-header column with the keyboard", async () => {
    const user = userEvent.setup();
    renderRegion();

    const region = screen.getByTestId("tracks-region");
    const separator = screen.getByRole("separator", {
      name: "Resize track headers"
    });
    expect(separator).toHaveAttribute("aria-orientation", "vertical");
    expect(separator).toHaveAttribute("aria-valuenow", "184");

    separator.focus();
    await user.keyboard("{ArrowRight}");

    expect(separator).toHaveAttribute("aria-valuenow", "200");
    expect(region).toHaveStyle("--timeline-track-header-width: 200px");
  });

  it("names the instrument and the preset the track's voice matches", () => {
    renderRegion();
    seedMidiTrack();

    expect(instrumentSelect()).toHaveTextContent("WT-1 Wavetable");
    expect(presetSelect()).toHaveTextContent("Prime Lead");
  });

  it("starts a new instrument on its first preset and lists only its presets", async () => {
    const user = userEvent.setup();
    renderRegion();
    const trackId = seedMidiTrack();

    await user.click(instrumentSelect());
    await user.click(await screen.findByRole("option", { name: "DR-1 Drums" }));

    expect(
      useTimelineStore.getState().tracks.find((t) => t.id === trackId)?.instrument
    ).toEqual(findInstrumentPreset("dr1-cinematic")?.instrument);
    await user.click(presetSelect());
    const options = screen.getAllByRole("option").map((option) => option.textContent);
    expect(options.slice(0, 3)).toEqual(["Cinematic Kit", "TR-Void Kit", "Room One"]);
    expect(options).not.toContain("Prime Lead");
  });

  it("offers no preset select for a sampler", async () => {
    const user = userEvent.setup();
    renderRegion();
    seedMidiTrack();

    await user.click(instrumentSelect());
    await user.click(await screen.findByRole("option", { name: "Sampler" }));

    expect(
      screen.queryByRole("combobox", { name: /preset for bass/i })
    ).not.toBeInTheDocument();
  });

  it("writes the picked preset's instrument onto the track", async () => {
    const user = userEvent.setup();
    renderRegion();
    const trackId = seedMidiTrack();

    await user.click(presetSelect());
    await user.click(await screen.findByRole("option", { name: "Bloom Pad" }));

    const track = useTimelineStore
      .getState()
      .tracks.find((t) => t.id === trackId);
    expect(track?.instrument).toEqual(
      findInstrumentPreset("wt1-bloom-pad")?.instrument
    );
  });

  it("leaves the instrument blank for a legacy voice", () => {
    renderRegion();
    const trackId = seedMidiTrack();

    act(() => {
      useTimelineStore.getState().setTrackInstrument(trackId, {
        type: "subtractive",
        waveform: "sine",
        attackMs: 7,
        decayMs: 7,
        sustain: 0.3,
        releaseMs: 7,
        cutoffHz: 900,
        resonance: 3,
        gainDb: -2
      });
    });

    expect(shownValue(instrumentSelect())).toBe("");
    expect(
      screen.queryByRole("combobox", { name: /preset for bass/i })
    ).not.toBeInTheDocument();
  });

  it("leaves the preset blank once the voice has been edited by hand", () => {
    renderRegion();
    const trackId = seedMidiTrack();

    act(() => {
      useTimelineStore.getState().setTrackInstrument(trackId, {
        ...DEFAULT_TIMELINE_INSTRUMENT,
        gainDb: -1
      });
    });

    expect(instrumentSelect()).toHaveTextContent("WT-1 Wavetable");
    expect(shownValue(presetSelect())).toBe("");
  });

  it("edits a FableSynth voice with its own controls", async () => {
    const user = userEvent.setup();
    renderRegion();
    seedMidiTrack();

    await user.click(instrumentSelect());
    await user.click(await screen.findByRole("option", { name: "BL-1 Bass" }));
    await user.click(screen.getByRole("button", { name: "Edit instrument" }));

    // BL-1 exposes the device's oscillator, filter, envelope, accent and glide
    // modules rather than the built-in synth's waveform control.
    expect(
      screen.queryByRole("combobox", { name: /waveform/i })
    ).not.toBeInTheDocument();
    expect(screen.getByRole("slider", { name: "Drive" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "OSC" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "ENV" })).toBeInTheDocument();
    expect(screen.getByRole("slider", { name: "Accent amount" })).toBeInTheDocument();
    expect(
      screen.getByRole("slider", { name: "Slide time" })
    ).toBeInTheDocument();
  });

  it("exposes both WT-1 oscillators and envelopes", async () => {
    const user = userEvent.setup();
    renderRegion();
    seedMidiTrack();

    await user.click(presetSelect());
    await user.click(
      await screen.findByRole("option", { name: "Prime Lead" })
    );
    await user.click(screen.getByRole("button", { name: "Edit instrument" }));

    expect(screen.getByRole("region", { name: "OSC A" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "OSC B" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "AMP ENV" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "MOD ENV" })).toBeInTheDocument();
  });

  it("selects and edits DR-1 pads", async () => {
    const user = userEvent.setup();
    renderRegion();
    seedMidiTrack();

    await user.click(instrumentSelect());
    await user.click(await screen.findByRole("option", { name: "DR-1 Drums" }));
    await user.click(presetSelect());
    await user.click(
      await screen.findByRole("option", { name: "TR-Void Kit" })
    );
    await user.click(screen.getByRole("button", { name: "Edit instrument" }));

    expect(screen.getByRole("region", { name: "PADS" })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Edit pad 1: Kick" })
    ).toHaveAttribute("aria-pressed", "true");

    await user.click(screen.getByRole("button", { name: "Edit pad 3: Snare" }));

    expect(screen.getByText("03 · SNARE")).toBeInTheDocument();
    expect(
      within(screen.getByRole("region", { name: "NOISE + RING" })).getByRole(
        "slider",
        { name: "Noise level" }
      )
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole("region", { name: "PITCH ENV" })).getByRole(
        "slider",
        { name: "Pitch amount" }
      )
    ).toBeInTheDocument();
  });

  it("opens the instrument editor from the Edit toggle", async () => {
    const user = userEvent.setup();
    renderRegion();
    const trackId = seedMidiTrack();

    expect(
      screen.queryByTestId(`track-instrument-panel-${trackId}`)
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Edit instrument" }));

    expect(
      screen.getByTestId(`track-instrument-panel-${trackId}`)
    ).toBeInTheDocument();
    expect(playAuditionNote).not.toHaveBeenCalled();
  });

  it("auditions a new supported voice and keeps the panel outside track lanes", async () => {
    const user = userEvent.setup();
    renderRegion();
    seedMidiTrack();
    await user.click(screen.getByRole("button", {name: "Edit instrument"}));
    expect(within(screen.getByTestId("tracks-region")).queryByTestId(/track-instrument-panel/)).not.toBeInTheDocument();
    const picker = screen.getByRole("combobox", {name: "Instrument"});
    await user.click(picker);
    expect(screen.queryByRole("option", {name: "Saw Lead"})).not.toBeInTheDocument();
    await user.click(screen.getByRole("option", {name: "BL-1 Bass"}));
    expect(useTimelineStore.getState().tracks[0].instrument?.type).toBe("bass");
    await new Promise(resolve => setTimeout(resolve, 200));
    expect(playAuditionNote).toHaveBeenCalledTimes(1);
  });

  it("toggles a keyboard independently for each instrument track, including drums", async () => {
    const user = userEvent.setup();
    renderRegion();
    const bassId = seedMidiTrack();
    let drumId = "";
    act(() => {
      useTimelineStore.getState().addTrack("midi", "Drums");
      drumId = useTimelineStore.getState().tracks[1].id;
      useTimelineStore.getState().setTrackInstrument(drumId, findInstrumentPreset("dr1-tr-void")!.instrument);
      useTimelineUIStore.getState().toggleExpandedInstrument(bassId);
    });
    expect(screen.queryByRole("region", {name: "KEYS"})).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", {name: "Keyboard"}));
    expect(screen.getByRole("region", {name: "KEYS"})).toBeInTheDocument();
    act(() => useTimelineUIStore.getState().toggleExpandedInstrument(drumId));
    expect(screen.queryByRole("region", {name: "KEYS"})).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", {name: "Keyboard"}));
    expect(screen.getByRole("region", {name: "KEYS"})).toBeInTheDocument();
    await user.click(screen.getByRole("button", {name: "Keyboard"}));
    act(() => useTimelineUIStore.getState().toggleExpandedInstrument(bassId));
    expect(screen.getByRole("region", {name: "KEYS"})).toBeInTheDocument();
  });
});
