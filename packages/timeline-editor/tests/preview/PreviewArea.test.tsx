// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ThemeRoot } from "@nodetool-ai/ui";
import { createMemoryHost } from "@nodetool-ai/editor-host-memory";
import { EditorHostProvider } from "@nodetool-ai/editor-kit/host";
import { EnglishEditorLocaleProvider } from "@nodetool-ai/editor-kit/locale";

Object.defineProperty(globalThis, "AudioContext", {
  value: class AudioContext {},
  configurable: true,
  writable: true
});

type MockPlaybackSnapshot = { currentTimeMs: number; isPlaying: boolean };
type MockPlaybackListener = (
  state: MockPlaybackSnapshot,
  previous: MockPlaybackSnapshot
) => void;

const {
  mockScheduleClips,
  mockAddClips,
  mockStopClips,
  mockPlayGrain,
  mockPlay,
  mockPause,
  mockStop,
  mockSetCurrentTimeMs,
  mockSeek,
  mockSetRate,
  mockSetTimeMs,
  mockSubscribeTime,
  mockToggleMatteView,
  mockGetAsset,
  state
} = vi.hoisted(() => ({
  mockScheduleClips: vi.fn().mockResolvedValue(undefined),
  mockAddClips: vi.fn().mockResolvedValue(undefined),
  mockStopClips: vi.fn(),
  mockPlayGrain: vi.fn().mockResolvedValue(undefined),
  mockPlay: vi.fn(),
  mockPause: vi.fn(),
  mockStop: vi.fn(),
  mockSetCurrentTimeMs: vi.fn(),
  mockSeek: vi.fn(),
  mockSetRate: vi.fn(),
  mockSetTimeMs: vi.fn(),
  mockSubscribeTime: vi.fn(() => () => {}),
  mockToggleMatteView: vi.fn(),
  mockGetAsset: vi.fn(),
  state: {
    mockCurrentTimeMs: 0,
    mockIsPlaying: false,
    mockDurationMs: 60_000,
    mockClips: [] as unknown[],
    mockTracks: [] as unknown[],
    mockTimelineListeners: new Set<() => void>(),
    mockPlaybackListeners: new Set<MockPlaybackListener>(),
    mockMatteViewEnabled: false,
    mockSelectedClipIds: new Set<string>()
  }
}));

vi.mock("../../src/components/preview/PreviewCompositor.js", () => ({
  PreviewCompositor: () =>
    React.createElement("div", { "data-testid": "preview-compositor" })
}));

vi.mock("../../src/components/preview/AudioGraph.js", () => ({
  AudioGraph: class {
    ensureClip = vi.fn();
    schedulePlayback = vi.fn();
    stop = vi.fn();
    stopAll = vi.fn();
    suspend = vi.fn();
    resume = vi.fn();
    playFrom = vi.fn();
    scheduleClips = mockScheduleClips;
    addClips = mockAddClips;
    stopClips = mockStopClips;
    playGrain = mockPlayGrain;
    releaseGrain = vi.fn();
    scheduleClipsAt = vi.fn();
    seek = vi.fn();
    setMasterVolume = vi.fn();
    setMaster = vi.fn();
    setTempo = vi.fn();
    dispose = vi.fn();
    ensureClipBuffer = vi.fn().mockResolvedValue(undefined);
    getContext = () => ({
      resume: vi.fn().mockResolvedValue(undefined),
      suspend: vi.fn().mockResolvedValue(undefined),
      currentTime: 0,
      state: "suspended" as const,
      sampleRate: 48_000,
      createBuffer: (_channels: number, length: number) => ({
        getChannelData: () => new Float32Array(length)
      })
    });
  }
}));

/** Move the mocked playhead and notify store subscribers, as a scrub does. */
function movePlayhead(next: Partial<MockPlaybackSnapshot>) {
  const previous = { currentTimeMs: state.mockCurrentTimeMs, isPlaying: state.mockIsPlaying };
  state.mockCurrentTimeMs = next.currentTimeMs ?? state.mockCurrentTimeMs;
  state.mockIsPlaying = next.isPlaying ?? state.mockIsPlaying;
  const snapshot = { currentTimeMs: state.mockCurrentTimeMs, isPlaying: state.mockIsPlaying };
  for (const listener of state.mockPlaybackListeners) listener(snapshot, previous);
}

function setMockClips(clips: unknown[]) {
  state.mockClips = clips;
  for (const listener of state.mockTimelineListeners) listener();
}

vi.mock("../../src/stores/TimelinePlaybackStore.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/stores/TimelinePlaybackStore.js")>();
  const getState = () => ({
    currentTimeMs: state.mockCurrentTimeMs,
    isPlaying: state.mockIsPlaying,
    play: mockPlay,
    pause: mockPause,
    stop: mockStop,
    setCurrentTimeMs: mockSetCurrentTimeMs,
    seek: mockSeek,
    setRate: mockSetRate,
    rate: 1,
    seekNonce: 0,
    setTimeMs: mockSetTimeMs,
    getTimeMs: () => state.mockCurrentTimeMs,
    subscribeTime: mockSubscribeTime,
    audioGraph: null,
    setAudioGraph: vi.fn()
  });
  const useTimelinePlaybackStore = <T,>(
    selector: (s: ReturnType<typeof getState>) => T
  ) => {
    const s = getState();
    return selector ? selector(s) : s;
  };
  useTimelinePlaybackStore.getState = getState;
  return {
    ...actual,
    useTimelinePlaybackStore,
    useTimelinePlaybackStoreApi: () => ({
      getState,
      subscribe: (listener: MockPlaybackListener) => {
        state.mockPlaybackListeners.add(listener);
        return () => state.mockPlaybackListeners.delete(listener);
      }
    })
  };
});

vi.mock("../../src/stores/TimelineStore.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/stores/TimelineStore.js")>();
  const getState = () => ({
    clips: state.mockClips,
    tracks: state.mockTracks,
    durationMs: state.mockDurationMs
  });
  const useTimelineStore = <T,>(
    selector: (s: ReturnType<typeof getState>) => T
  ) => {
    const s = getState();
    return selector ? selector(s) : s;
  };
  useTimelineStore.getState = getState;
  return {
    ...actual,
    useTimelineStore,
    useTimelineStoreApi: () => ({
      getState,
      subscribe: (listener: () => void) => {
        state.mockTimelineListeners.add(listener);
        return () => state.mockTimelineListeners.delete(listener);
      }
    })
  };
});

vi.mock("../../src/stores/TimelineUIStore.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/stores/TimelineUIStore.js")>();
  const getState = () => ({
    matteViewEnabled: state.mockMatteViewEnabled,
    toggleMatteView: mockToggleMatteView,
    selectedClipIds: state.mockSelectedClipIds
  });
  const useTimelineUIStore = <T,>(
    selector: (s: ReturnType<typeof getState>) => T
  ) => {
    const s = getState();
    return selector ? selector(s) : s;
  };
  useTimelineUIStore.getState = getState;
  return { ...actual, useTimelineUIStore };
});

vi.mock("@nodetool-ai/editor-kit/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@nodetool-ai/editor-kit/host")>();
  const media = {
    get: async (id: string) => {
      mockGetAsset(id);
      return { id, get_url: "https://cdn.example.com/audio.wav" };
    }
  };
  return { ...actual, useHost: () => ({ ...actual.useHost(), media }) };
});

import english from "../../src/locales/en.js";
import {
  createTimelineInstance,
  TimelineProvider,
  type TimelineInstance
} from "../../src/stores/TimelineInstance.js";
import { PreviewArea } from "../../src/components/preview/PreviewArea.js";

afterEach(cleanup);

let instance: TimelineInstance;

const renderPreview = (props = {}) =>
  render(
    <ThemeRoot>
      <EnglishEditorLocaleProvider english={english}>
        <EditorHostProvider host={createMemoryHost()}>
          <TimelineProvider instance={instance}>
            <PreviewArea fps={30} {...props} />
          </TimelineProvider>
        </EditorHostProvider>
      </EnglishEditorLocaleProvider>
    </ThemeRoot>
  );

describe("PreviewArea", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    instance = createTimelineInstance();
    mockScheduleClips.mockResolvedValue(undefined);
    mockAddClips.mockResolvedValue(undefined);
    state.mockCurrentTimeMs = 0;
    state.mockIsPlaying = false;
    state.mockDurationMs = 60_000;
    state.mockClips = [];
    state.mockTracks = [];
    state.mockTimelineListeners.clear();
    state.mockMatteViewEnabled = false;
    state.mockSelectedClipIds = new Set<string>();
    instance.ui.setState({ audition: null });
    state.mockPlaybackListeners.clear();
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
      state.mockClips = [audioClip];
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
      state.mockClips = [audioClip];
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
      state.mockClips = [audioClip];
      renderPreview();
      act(() => movePlayhead({ currentTimeMs: 500 }));
      await flushAsync();
      expect(mockPlayGrain).not.toHaveBeenCalled();
    });

    it("plays nothing for a pause or for moves during playback", async () => {
      state.mockClips = [audioClip];
      state.mockIsPlaying = true;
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
      state.mockClips = [mattedClip("generating")];
      state.mockSelectedClipIds = new Set(["shot"]);
      renderPreview();
      await userEvent.click(screen.getByRole("button", { name: "Preview options" }));
      expect(screen.getByRole("menuitemcheckbox", { name: /show matte/i })).toHaveAttribute(
        "aria-disabled",
        "true"
      );
    });

    it("toggles the view for a clip that has one", async () => {
      state.mockClips = [mattedClip("ready")];
      state.mockSelectedClipIds = new Set(["shot"]);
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
      await waitFor(() => {
        expect(screen.queryByRole("slider", { name: "Volume" })).not.toBeInTheDocument();
      });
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
      state.mockIsPlaying = false;
      renderPreview();
      expect(screen.getByRole("button", { name: "Play" })).toBeInTheDocument();
    });

    it("shows Pause button when playing", () => {
      state.mockIsPlaying = true;
      renderPreview();
      expect(
        screen.getByRole("button", { name: "Pause" })
      ).toBeInTheDocument();
    });
  });

  describe("live position while playing", () => {
    it("moves the timecode with the playhead", () => {
      state.mockIsPlaying = true;
      state.mockCurrentTimeMs = 0;
      renderPreview();
      act(() => {
        for (const [listener] of mockSubscribeTime.mock.calls as unknown as Array<
          [(ms: number) => void]
        >) {
          listener(12_000);
        }
      });
      expect(screen.getByText("00:00:12:00")).toBeInTheDocument();
      state.mockIsPlaying = false;
    });
  });

  describe("keyboard shortcuts", () => {
    it("calls stop on Home key", () => {
      state.mockIsPlaying = true;
      renderPreview();
      fireEvent.keyDown(screen.getByTestId("preview-area"), { key: "Home" });
      expect(mockStop).toHaveBeenCalled();
    });

    it("stops and resets on End key", () => {
      state.mockIsPlaying = true;
      renderPreview();
      fireEvent.keyDown(screen.getByTestId("preview-area"), { key: "End" });
      expect(mockStop).toHaveBeenCalled();
    });

    it("steps frames with ArrowLeft and ArrowRight when paused", () => {
      state.mockIsPlaying = false;
      state.mockCurrentTimeMs = 1000;
      renderPreview({ fps: 30 });
      fireEvent.keyDown(screen.getByTestId("preview-area"), { key: "ArrowRight" });
      expect(mockSetCurrentTimeMs).toHaveBeenCalledWith(expect.closeTo(1000 + 1000 / 30, 1));
      fireEvent.keyDown(screen.getByTestId("preview-area"), { key: "ArrowLeft" });
      expect(mockSetCurrentTimeMs).toHaveBeenCalledWith(expect.closeTo(1000 - 1000 / 30, 1));
    });

    it("ignores ArrowLeft and ArrowRight frame step while playing", () => {
      state.mockIsPlaying = true;
      renderPreview({ fps: 30 });
      fireEvent.keyDown(screen.getByTestId("preview-area"), { key: "ArrowLeft" });
      fireEvent.keyDown(screen.getByTestId("preview-area"), { key: "ArrowRight" });
      expect(mockSetCurrentTimeMs).not.toHaveBeenCalled();
    });
  });

  describe("transport buttons", () => {
    it("does not navigate to a stale stored duration boundary", () => {
      state.mockDurationMs = 60_000;
      state.mockClips = [{ id: "clip", startMs: 0, durationMs: 10_000 }];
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
      state.mockClips = [
        { id: "a", startMs: 0, durationMs: 4_000 },
        { id: "b", startMs: 4_000, durationMs: 4_000 }
      ];
      renderPreview();
      fireEvent.click(screen.getByRole("button", { name: "Go to start" }));
      expect(mockSetCurrentTimeMs).toHaveBeenCalledWith(0);
    });

    it("refreshes a playing MIDI clip after mix controls change", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const user = userEvent.setup({ delay: null });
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
      state.mockClips = [midiClip];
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
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const user = userEvent.setup({ delay: null });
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
      state.mockClips = [audioClip, unaffectedClip];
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
        vi.useFakeTimers({ shouldAdvanceTime: true });
        const user = userEvent.setup({ delay: null });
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
        state.mockClips = [audioClip, unaffectedClip];
        renderPreview();

        await user.click(screen.getByRole("button", { name: "Play" }));
        await act(async () => {
          await Promise.resolve();
          await Promise.resolve();
        });

        state.mockCurrentTimeMs = 4_000;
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
        vi.useFakeTimers({ shouldAdvanceTime: true });
        const user = userEvent.setup({ delay: null });
        state.mockTracks = [videoTrack];
        state.mockClips = [shot];
        renderPreview();

        await user.click(screen.getByRole("button", { name: "Play" }));
        await act(async () => {
          await Promise.resolve();
          await Promise.resolve();
        });

        expect(mockScheduleClips).not.toHaveBeenCalled();
      });

      it("schedules an extracted audio-track clip instead of its linked video clip", async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        const user = userEvent.setup({ delay: null });
        state.mockTracks = [videoTrack, audioTrack];
        state.mockClips = [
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
        vi.useFakeTimers({ shouldAdvanceTime: true });
        const user = userEvent.setup({ delay: null });
        const partner = {
          ...shot,
          id: "partner",
          trackId: "audio-track",
          mediaType: "audio",
          linkId: "L"
        };
        const linkedShot = { ...shot, linkId: "L" };
        state.mockTracks = [videoTrack, audioTrack];
        state.mockClips = [linkedShot, partner];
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
        vi.useFakeTimers({ shouldAdvanceTime: true });
        const user = userEvent.setup({ delay: null });
        state.mockClips = [audioClip];
        instance.ui.setState({ audition: { clipId: "audio-take", takeId: "take-2" } });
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
        vi.useFakeTimers({ shouldAdvanceTime: true });
        const user = userEvent.setup({ delay: null });
        state.mockClips = [audioClip];
        renderPreview();

        await user.click(screen.getByRole("button", { name: "Play" }));
        await act(async () => {
          await Promise.resolve();
          await Promise.resolve();
        });
        expect(
          mockScheduleClips.mock.calls[0][0][0].clip.currentAssetId
        ).toBe("asset-original");

        state.mockCurrentTimeMs = 2_000;
        mockStopClips.mockClear();
        mockAddClips.mockClear();
        await act(async () => {
          instance.ui.setState({ audition: { clipId: "audio-take", takeId: "take-2" } });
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
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const user = userEvent.setup({ delay: null });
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
      state.mockClips = [midiClip];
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
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const user = userEvent.setup({ delay: null });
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
      state.mockClips = [midiClip];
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
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const user = userEvent.setup({ delay: null });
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
      state.mockClips = [midiClip];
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
      state.mockCurrentTimeMs = 1500;
      renderPreview({ fps: 30 });
      // 1.5s at 30fps = frame 45 → 00:00:01:15
      expect(screen.getByText("00:00:01:15")).toBeInTheDocument();
    });

    it("formats 60 seconds as 00:01:00:00 at 30 fps", () => {
      state.mockCurrentTimeMs = 60_000;
      renderPreview({ fps: 30 });
      expect(screen.getByText("00:01:00:00")).toBeInTheDocument();
    });

    it("shows the live clip extent when the stored duration is stale", () => {
      state.mockDurationMs = 60_000;
      state.mockClips = [
        { id: "clip", startMs: 0, durationMs: 10_000 }
      ];
      renderPreview();
      expect(screen.getByText("/00:00:10:00")).toBeInTheDocument();
    });

    it("uses the same rounded frame as the playhead at fractional frames", () => {
      state.mockCurrentTimeMs = 4825;
      renderPreview({ fps: 30 });
      expect(screen.getByText("00:00:04:25")).toBeInTheDocument();
    });
  });
});
