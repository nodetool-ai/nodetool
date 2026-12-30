import React from "react";
import { installGlobal } from "../../../../test-utils/doubles";
import { act, screen, fireEvent, waitFor } from "@testing-library/react";
import { render } from "../../../../test-utils/renderTimeline";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";
import mockTheme from "../../../../__mocks__/themeMock";

installGlobal("AudioContext", class AudioContext {});

jest.mock("@nodetool-ai/timeline-editor/views/preview/PreviewCompositor", () => ({
  PreviewCompositor: () =>
    React.createElement("div", { "data-testid": "preview-compositor" })
}));

const mockScheduleClips = jest.fn().mockResolvedValue(undefined);
const mockAddClips = jest.fn().mockResolvedValue(undefined);
const mockStopClips = jest.fn();
const mockPlayGrain = jest.fn().mockResolvedValue(undefined);

jest.mock("@nodetool-ai/timeline-editor/components/preview/AudioGraph", () => {
  return {
    AudioGraph: class {
      ensureClip = jest.fn();
      schedulePlayback = jest.fn();
      stop = jest.fn();
      stopAll = jest.fn();
      suspend = jest.fn();
      resume = jest.fn();
      playFrom = jest.fn();
      scheduleClips = mockScheduleClips;
      addClips = mockAddClips;
      stopClips = mockStopClips;
      playGrain = mockPlayGrain;
      releaseGrain = jest.fn();
      scheduleClipsAt = jest.fn();
      seek = jest.fn();
      setMasterVolume = jest.fn();
      setMaster = jest.fn();
      setTempo = jest.fn();
      dispose = jest.fn();
      ensureClipBuffer = jest.fn().mockResolvedValue(undefined);
      getContext = () => ({
        resume: jest.fn().mockResolvedValue(undefined),
        suspend: jest.fn().mockResolvedValue(undefined),
        currentTime: 0,
        state: "suspended" as const,
        sampleRate: 48_000,
        createBuffer: (_channels: number, length: number) => ({
          getChannelData: () => new Float32Array(length)
        })
      });
    }
  };
});

const mockPlay = jest.fn();
const mockPause = jest.fn();
const mockStop = jest.fn();
const mockSetCurrentTimeMs = jest.fn();
const mockSeek = jest.fn();
const mockSetRate = jest.fn();
const mockSetTimeMs = jest.fn();
const mockSubscribeTime = jest.fn(() => () => {});

let mockCurrentTimeMs = 0;
let mockIsPlaying = false;
let mockDurationMs = 60_000;
let mockClips: unknown[] = [];
let mockTracks: unknown[] = [];
const mockTimelineListeners = new Set<() => void>();
type MockPlaybackSnapshot = { currentTimeMs: number; isPlaying: boolean };
type MockPlaybackListener = (
  state: MockPlaybackSnapshot,
  previous: MockPlaybackSnapshot
) => void;
const mockPlaybackListeners = new Set<MockPlaybackListener>();

/** Move the mocked playhead and notify store subscribers, as a scrub does. */
function movePlayhead(next: Partial<MockPlaybackSnapshot>) {
  const previous = { currentTimeMs: mockCurrentTimeMs, isPlaying: mockIsPlaying };
  mockCurrentTimeMs = next.currentTimeMs ?? mockCurrentTimeMs;
  mockIsPlaying = next.isPlaying ?? mockIsPlaying;
  const state = { currentTimeMs: mockCurrentTimeMs, isPlaying: mockIsPlaying };
  for (const listener of mockPlaybackListeners) listener(state, previous);
}

function setMockClips(clips: unknown[]) {
  mockClips = clips;
  for (const listener of mockTimelineListeners) listener();
}

jest.mock("@nodetool-ai/timeline-editor/stores/TimelinePlaybackStore", () => {
  const getState = () => ({
    currentTimeMs: mockCurrentTimeMs,
    isPlaying: mockIsPlaying,
    play: mockPlay,
    pause: mockPause,
    stop: mockStop,
    setCurrentTimeMs: mockSetCurrentTimeMs,
    seek: mockSeek,
    setRate: mockSetRate,
    rate: 1,
    seekNonce: 0,
    setTimeMs: mockSetTimeMs,
    getTimeMs: () => mockCurrentTimeMs,
    subscribeTime: mockSubscribeTime,
    audioGraph: null,
    setAudioGraph: jest.fn()
  });
  const useTimelinePlaybackStore = <T,>(
    selector: (s: ReturnType<typeof getState>) => T
  ) => {
    const state = getState();
    return selector ? selector(state) : state;
  };
  useTimelinePlaybackStore.getState = getState;
  return { ...jest.requireActual<typeof import("@nodetool-ai/timeline-editor/stores/TimelinePlaybackStore")>("@nodetool-ai/timeline-editor/stores/TimelinePlaybackStore"),
    useTimelinePlaybackStore,
    useTimelinePlaybackStoreApi: () => ({
      getState,
      subscribe: (listener: MockPlaybackListener) => {
        mockPlaybackListeners.add(listener);
        return () => mockPlaybackListeners.delete(listener);
      }
    })
  };
});

jest.mock("@nodetool-ai/timeline-editor/stores/TimelineStore", () => {
  const getState = () => ({
    clips: mockClips,
    tracks: mockTracks,
    durationMs: mockDurationMs
  });
  const useTimelineStore = <T,>(
    selector: (s: ReturnType<typeof getState>) => T
  ) => {
    const state = getState();
    return selector ? selector(state) : state;
  };
  useTimelineStore.getState = getState;
  return { ...jest.requireActual<typeof import("@nodetool-ai/timeline-editor/stores/TimelineStore")>("@nodetool-ai/timeline-editor/stores/TimelineStore"),
    useTimelineStore,
    useTimelineStoreApi: () => ({
      getState,
      subscribe: (listener: () => void) => {
        mockTimelineListeners.add(listener);
        return () => mockTimelineListeners.delete(listener);
      }
    })
  };
});

let mockMatteViewEnabled = false;
let mockSelectedClipIds = new Set<string>();
const mockToggleMatteView = jest.fn();
import { useTimelineUIStore as webUI } from "../../../../editor_host/timeline/TimelineInstance";

jest.mock("@nodetool-ai/timeline-editor/stores/TimelineUIStore", () => {
  const getState = () => ({
    matteViewEnabled: mockMatteViewEnabled,
    toggleMatteView: mockToggleMatteView,
    selectedClipIds: mockSelectedClipIds,

  });
  const useTimelineUIStore = <T,>(
    selector: (s: ReturnType<typeof getState>) => T
  ) => {
    const state = getState();
    return selector ? selector(state) : state;
  };
  useTimelineUIStore.getState = getState;
  return { ...jest.requireActual<typeof import("@nodetool-ai/timeline-editor/stores/TimelineUIStore")>("@nodetool-ai/timeline-editor/stores/TimelineUIStore"), useTimelineUIStore };
});

/** Records each asset lookup through the media host. */
const mockGetAsset = jest.fn();

jest.mock("@nodetool-ai/editor-kit/host", () => {
  const actual = jest.requireActual<typeof import("@nodetool-ai/editor-kit/host")>("@nodetool-ai/editor-kit/host");
  const media = { get: async (id: string) => { mockGetAsset(id); return { id, get_url:"https://cdn.example.com/audio.wav" }; } };
  return { ...actual, useHost: () => ({ ...actual.useHost(), media }) };
});

import { PreviewArea } from "@nodetool-ai/timeline-editor/views/preview/PreviewArea";

const renderPreview = (props = {}) =>
  render(
    <ThemeProvider theme={mockTheme}>
      <PreviewArea fps={30} {...props} />
    </ThemeProvider>
  );

describe("PreviewArea", () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    mockScheduleClips.mockResolvedValue(undefined);
    mockAddClips.mockResolvedValue(undefined);
    mockCurrentTimeMs = 0;
    mockIsPlaying = false;
    mockDurationMs = 60_000;
    mockClips = [];
    mockTracks = [];
    mockTimelineListeners.clear();
    mockMatteViewEnabled = false;
    mockSelectedClipIds = new Set<string>();
    webUI.setState({ audition: null });
    mockPlaybackListeners.clear();
    mockPlayGrain.mockResolvedValue(undefined);
  });

  describe("audio scrub", () => {
    const audioClip = {
      id: "a1",
      trackId: "t1",
      mediaType: "audio",
      currentAssetId: "asset-1",
      sourceType: "imported",
      status: "generated",
      startMs: 1000,
      durationMs: 4000
    };

    const flushAsync = async () => {
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });
    };

    it("plays a grain of the clip under a paused playhead move", async () => {
      mockClips = [audioClip];
      renderPreview();
      act(() => movePlayhead({ currentTimeMs: 2500 }));
      await flushAsync();

      expect(mockPlayGrain).toHaveBeenCalledTimes(1);
      const [scheduled, , atMs] = mockPlayGrain.mock.calls[0];
      expect(atMs).toBe(2500);
      expect(scheduled.map((c: { clip: { id: string } }) => c.clip.id)).toEqual([
        "a1"
      ]);
    });

    it("looks each asset up once across a drag", async () => {
      mockClips = [audioClip];
      renderPreview();
      for (const atMs of [2000, 2100, 2200]) {
        act(() => movePlayhead({ currentTimeMs: atMs }));
        await flushAsync();
      }
      await waitFor(() => expect(mockPlayGrain).toHaveBeenCalledTimes(2));
      expect(
        mockGetAsset.mock.calls.filter(([id]) => id === "asset-1")
      ).toHaveLength(1);
    });

    it("plays nothing where no clip sounds", async () => {
      mockClips = [audioClip];
      renderPreview();
      act(() => movePlayhead({ currentTimeMs: 500 }));
      await flushAsync();
      expect(mockPlayGrain).not.toHaveBeenCalled();
    });

    it("plays nothing for a pause or for moves during playback", async () => {
      mockClips = [audioClip];
      mockIsPlaying = true;
      renderPreview();
      act(() => movePlayhead({ currentTimeMs: 2000 }));
      act(() => movePlayhead({ currentTimeMs: 2600, isPlaying: false }));
      await flushAsync();
      expect(mockPlayGrain).not.toHaveBeenCalled();
    });
  });

  it("expands without the Fullscreen API and keeps the compositor mounted", async () => {
    renderPreview();
    const compositor = screen.getByTestId("preview-compositor");
    await userEvent.click(screen.getByRole("button", { name: "Fullscreen" }));
    expect(screen.getByRole("button", { name: "Exit fullscreen" })).toBeVisible();
    expect(screen.getByLabelText("Preview area")).toHaveAttribute("data-expanded", "true");
    expect(screen.getByTestId("preview-compositor")).toBe(compositor);
    await userEvent.keyboard("{Escape}");
    expect(screen.getByRole("button", { name: "Fullscreen" })).toBeVisible();
    expect(screen.getByTestId("preview-compositor")).toBe(compositor);
  });

  it("has no preview quality control", () => {
    renderPreview({ sequenceWidth: 3840, sequenceHeight: 2160 });
    expect(
      screen.queryByRole("combobox", { name: "Preview quality" })
    ).toBeNull();
  });

  describe("show matte (in preview overflow menu, T5)", () => {
    const mattedClip = (status: "ready" | "generating") => ({
      id: "shot",
      startMs: 0,
      durationMs: 4000,
      generatedMatte: { assetId: "mask-1", status }
    });

    it("is offered only once the selected clip's matte is ready", async () => {
      mockClips = [mattedClip("generating")];
      mockSelectedClipIds = new Set(["shot"]);
      renderPreview();
      await userEvent.click(screen.getByRole("button", { name: "Preview options" }));
      expect(screen.getByRole("menuitemcheckbox", { name: /show matte/i })).toHaveAttribute(
        "aria-disabled",
        "true"
      );
    });

    it("toggles the view for a clip that has one", async () => {
      mockClips = [mattedClip("ready")];
      mockSelectedClipIds = new Set(["shot"]);
      renderPreview();

      await userEvent.click(screen.getByRole("button", { name: "Preview options" }));
      const toggle = screen.getByRole("menuitemcheckbox", { name: /show matte/i });
      expect(toggle).not.toHaveAttribute("aria-disabled", "true");
      await userEvent.click(toggle);
      expect(mockToggleMatteView).toHaveBeenCalledTimes(1);
    });

    it("is not offered with nothing selected", async () => {
      renderPreview();
      await userEvent.click(screen.getByRole("button", { name: "Preview options" }));
      expect(screen.getByRole("menuitemcheckbox", { name: /show matte/i })).toHaveAttribute(
        "aria-disabled",
        "true"
      );
    });
  });

  describe("rendering (T5 simplified transport)", () => {
    it("renders the compositor", () => {
      renderPreview();
      expect(screen.getByTestId("preview-compositor")).toBeInTheDocument();
    });

    it("renders the 6 simplified transport controls and drops Stop, step arrows, scrubber and inline fps", () => {
      renderPreview();
      expect(screen.getByRole("button", { name: "Go to start" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /play/i })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Go to end" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Volume" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Fullscreen" })).toBeInTheDocument();

      expect(screen.queryByRole("button", { name: /stop/i })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /step back/i })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /step forward/i })).not.toBeInTheDocument();
      expect(screen.queryByRole("slider", { name: "Scrub timeline" })).not.toBeInTheDocument();
      expect(screen.queryByText("30 fps")).not.toBeInTheDocument();
    });

    it("shows initial timecode 00:00:00:00", () => {
      renderPreview();
      expect(screen.getByText("00:00:00:00")).toBeInTheDocument();
    });

    it("opens the volume popover with mute toggle and slider", async () => {
      renderPreview();
      await userEvent.click(screen.getByRole("button", { name: "Volume" }));
      expect(screen.getByRole("slider", { name: "Volume" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Mute" })).toBeInTheDocument();
    });

    it("OPUS-16: redirects the volume popover portal into the fullscreen container and restores document.body on exit", async () => {
      renderPreview();
      const previewArea = screen.getByTestId("preview-area");

      // Idle: volume popover portals into document.body (outside previewArea).
      await userEvent.click(screen.getByRole("button", { name: "Volume" }));
      const idleSlider = screen.getByRole("slider", { name: "Volume" });
      expect(previewArea.contains(idleSlider)).toBe(false);
      await userEvent.keyboard("{Escape}");

      // Expanded / fullscreen: volume popover portals inside previewArea so it paints in the top layer.
      await userEvent.click(screen.getByRole("button", { name: "Fullscreen" }));
      expect(previewArea).toHaveAttribute("data-expanded", "true");
      await userEvent.click(screen.getByRole("button", { name: "Volume" }));
      const fullscreenSlider = screen.getByRole("slider", { name: "Volume" });
      expect(previewArea.contains(fullscreenSlider)).toBe(true);

      // First Escape closes the volume popover while keeping fullscreen active;
      // second Escape exits fullscreen.
      await userEvent.keyboard("{Escape}");
      expect(previewArea).toHaveAttribute("data-expanded", "true");
      await userEvent.keyboard("{Escape}");
      expect(previewArea).toHaveAttribute("data-expanded", "false");

      // After exit: volume popover portals back to document.body.
      await userEvent.click(screen.getByRole("button", { name: "Volume" }));
      const restoredSlider = screen.getByRole("slider", { name: "Volume" });
      expect(previewArea.contains(restoredSlider)).toBe(false);
    });

    it("hides duration when showDuration is off", () => {
      renderPreview({ showDuration: false });
      expect(screen.getByText("00:00:00:00")).toBeInTheDocument();
      expect(screen.queryByText("/00:01:00:00")).not.toBeInTheDocument();
    });
  });

  describe("play button state", () => {
    it("shows Play button when not playing", () => {
      mockIsPlaying = false;
      renderPreview();
      expect(screen.getByRole("button", { name: "Play" })).toBeInTheDocument();
    });

    it("shows Pause button when playing", () => {
      mockIsPlaying = true;
      renderPreview();
      expect(
        screen.getByRole("button", { name: "Pause" })
      ).toBeInTheDocument();
    });
  });

  describe("live position while playing", () => {
    it("moves the timecode with the playhead", () => {
      mockIsPlaying = true;
      mockCurrentTimeMs = 0;
      renderPreview();
      act(() => {
        for (const [listener] of mockSubscribeTime.mock.calls as unknown as Array<
          [(ms: number) => void]
        >) {
          listener(12_000);
        }
      });
      expect(screen.getByText("00:00:12:00")).toBeInTheDocument();
      mockIsPlaying = false;
    });
  });

  describe("keyboard shortcuts", () => {
    it("calls stop on Home key", () => {
      mockIsPlaying = true;
      renderPreview();
      fireEvent.keyDown(screen.getByTestId("preview-area"), { key: "Home" });
      expect(mockStop).toHaveBeenCalled();
    });

    it("stops and resets on End key", () => {
      mockIsPlaying = true;
      renderPreview();
      fireEvent.keyDown(screen.getByTestId("preview-area"), { key: "End" });
      expect(mockStop).toHaveBeenCalled();
    });

    it("steps frames with ArrowLeft and ArrowRight when paused", () => {
      mockIsPlaying = false;
      mockCurrentTimeMs = 1000;
      renderPreview({ fps: 30 });
      fireEvent.keyDown(screen.getByTestId("preview-area"), { key: "ArrowRight" });
      expect(mockSetCurrentTimeMs).toHaveBeenCalledWith(expect.closeTo(1000 + 1000 / 30, 1));
      fireEvent.keyDown(screen.getByTestId("preview-area"), { key: "ArrowLeft" });
      expect(mockSetCurrentTimeMs).toHaveBeenCalledWith(expect.closeTo(1000 - 1000 / 30, 1));
    });

    it("ignores ArrowLeft and ArrowRight frame step while playing", () => {
      mockIsPlaying = true;
      renderPreview({ fps: 30 });
      fireEvent.keyDown(screen.getByTestId("preview-area"), { key: "ArrowLeft" });
      fireEvent.keyDown(screen.getByTestId("preview-area"), { key: "ArrowRight" });
      expect(mockSetCurrentTimeMs).not.toHaveBeenCalled();
    });
  });

  describe("transport buttons", () => {
    it("does not navigate to a stale stored duration boundary", () => {
      mockDurationMs = 60_000;
      mockClips = [{ id: "clip", startMs: 0, durationMs: 10_000 }];
      renderPreview();
      fireEvent.keyDown(screen.getByTestId("preview-area"), {
        key: "ArrowRight",
        shiftKey: true
      });
      expect(mockSetCurrentTimeMs).toHaveBeenCalledWith(10_000);
    });

    it("goes to the start from the first transport button", () => {
      // Study 16: people press the skip-back icon to play from the
      // beginning, so it goes to 0, not to the previous clip boundary.
      mockClips = [
        { id: "a", startMs: 0, durationMs: 4_000 },
        { id: "b", startMs: 4_000, durationMs: 4_000 }
      ];
      renderPreview();
      fireEvent.click(screen.getByRole("button", { name: "Go to start" }));
      expect(mockSetCurrentTimeMs).toHaveBeenCalledWith(0);
    });

    it("refreshes a playing MIDI clip after mix controls change", async () => {
      jest.useFakeTimers();
      const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
      const midiClip = {
        id: "midi-1",
        trackId: "midi-track",
        name: "MIDI",
        mediaType: "midi",
        sourceType: "imported",
        status: "generated",
        startMs: 0,
        durationMs: 10_000,
        notes: [
          {
            id: "n1",
            startTick: 0,
            durationTicks: 960,
            pitch: 60,
            velocity: 100
          }
        ]
      };
      mockClips = [midiClip];
      renderPreview();

      await user.click(screen.getByRole("button", { name: "Play" }));
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(mockScheduleClips).toHaveBeenCalledTimes(1);

      await act(async () => {
        setMockClips([{ ...midiClip, volumeDb: -6 }]);
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(mockStopClips).toHaveBeenLastCalledWith(["midi-1"]);
      expect(mockAddClips).toHaveBeenCalledTimes(1);

      mockStopClips.mockClear();
      mockAddClips.mockClear();
      await act(async () => {
        setMockClips([{ ...midiClip, volumeDb: -6, muted: true }]);
        await Promise.resolve();
      });
      expect(mockStopClips).toHaveBeenCalledWith(["midi-1"]);
      expect(mockAddClips).not.toHaveBeenCalled();
    });

    it("stops deleted audio without restarting unaffected sources", async () => {
      jest.useFakeTimers();
      const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
      const audioClip = {
        id: "audio-deleted",
        trackId: "audio-track",
        name: "Deleted audio",
        mediaType: "audio",
        sourceType: "imported",
        status: "generated",
        currentAssetId: "asset-deleted",
        startMs: 0,
        durationMs: 10_000
      };
      const unaffectedClip = {
        ...audioClip,
        id: "audio-unaffected",
        name: "Unaffected audio",
        currentAssetId: "asset-unaffected"
      };
      mockClips = [audioClip, unaffectedClip];
      renderPreview();

      await user.click(screen.getByRole("button", { name: "Play" }));
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      mockStopClips.mockClear();
      mockAddClips.mockClear();
      await act(async () => {
        setMockClips([unaffectedClip]);
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(mockStopClips).toHaveBeenCalledWith(["audio-deleted"]);
      expect(mockAddClips).not.toHaveBeenCalled();
      expect(mockScheduleClips).toHaveBeenCalledTimes(1);
    });

    it.each([
      ["source", { currentAssetId: "asset-replaced" }],
      ["timing", { startMs: 500, inPointMs: 250, outPointMs: 9_000 }],
      ["rate", { speedMultiplier: 1.5 }],
      ["mix", { volumeDb: -6, fadeInMs: 250 }]
    ])(
      "reschedules an audio %s edit at the live playhead only",
      async (_, patch) => {
        jest.useFakeTimers();
        const user = userEvent.setup({
          advanceTimers: jest.advanceTimersByTime
        });
        const audioClip = {
          id: "audio-edited",
          trackId: "audio-track",
          name: "Edited audio",
          mediaType: "audio",
          sourceType: "imported",
          status: "generated",
          currentAssetId: "asset-1",
          startMs: 0,
          durationMs: 10_000,
          inPointMs: 0,
          outPointMs: 10_000,
          speedMultiplier: 1,
          volumeDb: 0
        };
        const unaffectedClip = {
          ...audioClip,
          id: "audio-unaffected",
          currentAssetId: "asset-2"
        };
        mockClips = [audioClip, unaffectedClip];
        renderPreview();

        await user.click(screen.getByRole("button", { name: "Play" }));
        await act(async () => {
          await Promise.resolve();
          await Promise.resolve();
        });

        mockCurrentTimeMs = 4_000;
        mockStopClips.mockClear();
        mockAddClips.mockClear();
        await act(async () => {
          setMockClips([
            {
              ...audioClip,
              ...patch
            },
            unaffectedClip
          ]);
          await Promise.resolve();
          await Promise.resolve();
          await Promise.resolve();
        });

        expect(mockStopClips).toHaveBeenCalledWith(["audio-edited"]);
        expect(mockAddClips).toHaveBeenCalledTimes(1);
        expect(mockAddClips.mock.calls[0][0]).toHaveLength(1);
        expect(mockAddClips.mock.calls[0][0][0].clip.id).toBe("audio-edited");
        // The graph samples the playhead after decode, so it gets the reader.
        expect((mockAddClips.mock.calls[0][2] as () => number)()).toBe(4_000);
        expect(mockScheduleClips).toHaveBeenCalledTimes(1);
      }
    );

    describe("audio playback uses audio tracks only", () => {
      const videoTrack = { id: "video-track", type: "video", index: 0, visible: true };
      const audioTrack = { id: "audio-track", type: "audio", index: 1, visible: true };
      const shot = {
        id: "shot",
        trackId: "video-track",
        name: "Shot",
        mediaType: "video",
        sourceType: "generated",
        status: "generated",
        currentAssetId: "asset-shot",
        startMs: 0,
        durationMs: 10_000,
        volumeDb: -3
      };

      it("does not schedule a standalone video clip through the audio graph", async () => {
        jest.useFakeTimers();
        const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
        mockTracks = [videoTrack];
        mockClips = [shot];
        renderPreview();

        await user.click(screen.getByRole("button", { name: "Play" }));
        await act(async () => {
          await Promise.resolve();
          await Promise.resolve();
        });

        expect(mockScheduleClips).not.toHaveBeenCalled();
      });

      it("schedules an extracted audio-track clip instead of its linked video clip", async () => {
        jest.useFakeTimers();
        const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
        mockTracks = [videoTrack, audioTrack];
        mockClips = [
          { ...shot, linkId: "L" },
          { ...shot, id: "partner", trackId: "audio-track", mediaType: "audio", linkId: "L" }
        ];
        renderPreview();

        await user.click(screen.getByRole("button", { name: "Play" }));
        await act(async () => {
          await Promise.resolve();
          await Promise.resolve();
        });

        const scheduled = mockScheduleClips.mock.calls[0][0];
        expect(scheduled.map((c: { clip: { id: string } }) => c.clip.id)).toEqual(["partner"]);
      });

      it("stops the linked audio-track clip when removed during playback without falling back to the video clip", async () => {
        jest.useFakeTimers();
        const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
        const partner = {
          ...shot,
          id: "partner",
          trackId: "audio-track",
          mediaType: "audio",
          linkId: "L"
        };
        const linkedShot = { ...shot, linkId: "L" };
        mockTracks = [videoTrack, audioTrack];
        mockClips = [linkedShot, partner];
        renderPreview();

        await user.click(screen.getByRole("button", { name: "Play" }));
        await act(async () => {
          await Promise.resolve();
          await Promise.resolve();
        });

        mockStopClips.mockClear();
        mockAddClips.mockClear();
        await act(async () => {
          setMockClips([linkedShot]);
          await Promise.resolve();
          await Promise.resolve();
        });

        expect(mockStopClips).toHaveBeenCalledWith(["partner"]);
        expect(mockAddClips).not.toHaveBeenCalled();
      });
    });

    describe("auditioning an audio take", () => {
      const audioClip = {
        id: "audio-take",
        trackId: "audio-track",
        name: "Voice",
        mediaType: "audio",
        sourceType: "imported",
        status: "generated",
        currentAssetId: "asset-original",
        startMs: 0,
        durationMs: 10_000,
        versions: [
          {
            id: "take-2",
            assetId: "asset-candidate",
            status: "success",
            createdAt: "2026-01-01T00:00:00Z"
          }
        ]
      };

      it("plays the auditioned take instead of the current one", async () => {
        jest.useFakeTimers();
        const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
        mockClips = [audioClip];
        webUI.setState({ audition: { clipId: "audio-take", takeId: "take-2" } });
        renderPreview();

        await user.click(screen.getByRole("button", { name: "Play" }));
        await act(async () => {
          await Promise.resolve();
          await Promise.resolve();
        });

        expect(mockScheduleClips).toHaveBeenCalledTimes(1);
        const scheduled = mockScheduleClips.mock.calls[0][0];
        expect(scheduled).toHaveLength(1);
        expect(scheduled[0].clip.currentAssetId).toBe("asset-candidate");
      });

      it("reschedules the clip when an audition starts during playback", async () => {
        jest.useFakeTimers();
        const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
        mockClips = [audioClip];
        renderPreview();

        await user.click(screen.getByRole("button", { name: "Play" }));
        await act(async () => {
          await Promise.resolve();
          await Promise.resolve();
        });
        expect(
          mockScheduleClips.mock.calls[0][0][0].clip.currentAssetId
        ).toBe("asset-original");

        mockCurrentTimeMs = 2_000;
        mockStopClips.mockClear();
        mockAddClips.mockClear();
        await act(async () => {
          webUI.setState({ audition: { clipId: "audio-take", takeId: "take-2" } });
          await Promise.resolve();
          await Promise.resolve();
          await Promise.resolve();
        });

        expect(mockStopClips).toHaveBeenCalledWith(["audio-take"]);
        expect(mockAddClips).toHaveBeenCalledTimes(1);
        expect(mockAddClips.mock.calls[0][0][0].clip.currentAssetId).toBe(
          "asset-candidate"
        );
      });
    });

    it("schedules MIDI immediately when it is unmuted during playback", async () => {
      jest.useFakeTimers();
      const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
      const midiClip = {
        id: "midi-muted",
        trackId: "midi-track",
        name: "Muted MIDI",
        mediaType: "midi",
        sourceType: "imported",
        startMs: 0,
        durationMs: 10_000,
        muted: true,
        notes: [
          {
            id: "n1",
            startTick: 0,
            durationTicks: 960,
            pitch: 60,
            velocity: 100
          }
        ]
      };
      mockClips = [midiClip];
      renderPreview();

      await user.click(screen.getByRole("button", { name: "Play" }));
      expect(mockScheduleClips).not.toHaveBeenCalled();

      await act(async () => {
        setMockClips([{ ...midiClip, muted: false }]);
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(mockAddClips).toHaveBeenCalledTimes(1);
    });

    it("serializes rapid MIDI refreshes so the newest mix is installed last", async () => {
      jest.useFakeTimers();
      const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
      const midiClip = {
        id: "midi-rapid",
        trackId: "midi-track",
        name: "MIDI",
        mediaType: "midi",
        sourceType: "imported",
        startMs: 0,
        durationMs: 10_000,
        notes: [
          {
            id: "n1",
            startTick: 0,
            durationTicks: 960,
            pitch: 60,
            velocity: 100
          }
        ]
      };
      mockClips = [midiClip];
      renderPreview();
      await user.click(screen.getByRole("button", { name: "Play" }));
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      let finishFirstRefresh!: () => void;
      mockAddClips.mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            finishFirstRefresh = resolve;
          })
      );

      await act(async () => {
        setMockClips([{ ...midiClip, volumeDb: -3 }]);
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(mockAddClips).toHaveBeenCalledTimes(1);

      await act(async () => {
        setMockClips([{ ...midiClip, volumeDb: -9 }]);
        await Promise.resolve();
      });
      expect(mockAddClips).toHaveBeenCalledTimes(1);

      await act(async () => {
        finishFirstRefresh();
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(mockAddClips).toHaveBeenCalledTimes(2);
      expect(mockAddClips.mock.calls[1][0][0].clip.volumeDb).toBe(-9);
    });

    it("reconciles MIDI edits made while initial scheduling is pending", async () => {
      jest.useFakeTimers();
      const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
      const midiClip = {
        id: "midi-starting",
        trackId: "midi-track",
        name: "MIDI",
        mediaType: "midi",
        sourceType: "imported",
        startMs: 0,
        durationMs: 10_000,
        notes: [
          {
            id: "n1",
            startTick: 0,
            durationTicks: 960,
            pitch: 60,
            velocity: 100
          }
        ]
      };
      let finishInitialSchedule!: () => void;
      mockScheduleClips.mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            finishInitialSchedule = resolve;
          })
      );
      mockClips = [midiClip];
      renderPreview();

      await user.click(screen.getByRole("button", { name: "Play" }));
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(mockScheduleClips).toHaveBeenCalledTimes(1);

      await act(async () => {
        setMockClips([{ ...midiClip, volumeDb: -12 }]);
        finishInitialSchedule();
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(mockStopClips).toHaveBeenCalledWith(["midi-starting"]);
      expect(mockAddClips).toHaveBeenCalledTimes(1);
      expect(mockAddClips.mock.calls[0][0][0].clip.volumeDb).toBe(-12);
    });
  });

  describe("timecode formatting", () => {
    it("formats 1.5 seconds as 00:00:01:15 at 30 fps", () => {
      mockCurrentTimeMs = 1500;
      renderPreview({ fps: 30 });
      // 1.5s at 30fps = frame 45 → 00:00:01:15
      expect(screen.getByText("00:00:01:15")).toBeInTheDocument();
    });

    it("formats 60 seconds as 00:01:00:00 at 30 fps", () => {
      mockCurrentTimeMs = 60_000;
      renderPreview({ fps: 30 });
      expect(screen.getByText("00:01:00:00")).toBeInTheDocument();
    });

    it("shows the live clip extent when the stored duration is stale", () => {
      mockDurationMs = 60_000;
      mockClips = [
        { id: "clip", startMs: 0, durationMs: 10_000 }
      ];
      renderPreview();
      expect(screen.getByText("/00:00:10:00")).toBeInTheDocument();
    });

    it("uses the same rounded frame as the playhead at fractional frames", () => {
      mockCurrentTimeMs = 4825;
      renderPreview({ fps: 30 });
      expect(screen.getByText("00:00:04:25")).toBeInTheDocument();
    });
  });
});
