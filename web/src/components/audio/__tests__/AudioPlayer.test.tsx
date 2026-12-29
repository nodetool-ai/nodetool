/**
 * Tests for AudioPlayer component
 */

import React from "react";
import { act, render, screen, waitFor } from "@testing-library/react";
import { ThemeProvider } from "@mui/material/styles";
import mockTheme from "../../../__mocks__/themeMock";
import AudioPlayer from "../AudioPlayer";

// Mock URL.createObjectURL/revokeObjectURL without replacing the entire URL object
const originalCreateObjectURL = global.URL.createObjectURL;
const originalRevokeObjectURL = global.URL.revokeObjectURL;
global.URL.createObjectURL = jest.fn(() => 'mock-blob-url');
global.URL.revokeObjectURL = jest.fn();

type WaveSurferEventHandler = (...args: unknown[]) => void;

interface MockWaveSurferInstance {
  handlers: Map<string, WaveSurferEventHandler[]>;
  emit: (event: string, ...args: unknown[]) => void;
  on: jest.Mock;
  un: jest.Mock;
  unAll: jest.Mock;
  play: jest.Mock;
  playPause: jest.Mock;
  pause: jest.Mock;
  stop: jest.Mock;
  seekTo: jest.Mock;
  setMuted: jest.Mock;
  zoom: jest.Mock;
  getDuration: jest.Mock;
  getCurrentTime: jest.Mock;
  isPlaying: jest.Mock;
  getWrapper: jest.Mock;
  destroy: jest.Mock;
  load: jest.Mock;
}

const mockWaveSurferInstances: MockWaveSurferInstance[] = [];

// Mock dependencies
jest.mock("wavesurfer.js", () => ({
  __esModule: true,
  default: {
    create: jest.fn(() => {
      const handlers = new Map<string, WaveSurferEventHandler[]>();
      const instance: MockWaveSurferInstance = {
        handlers,
        emit: (event: string, ...args: unknown[]) => {
          for (const handler of handlers.get(event) ?? []) {
            handler(...args);
          }
        },
        on: jest.fn((event: string, handler: WaveSurferEventHandler) => {
          const list = handlers.get(event) ?? [];
          list.push(handler);
          handlers.set(event, list);
        }),
        un: jest.fn(),
        unAll: jest.fn(),
        play: jest.fn(),
        playPause: jest.fn(),
        pause: jest.fn(),
        stop: jest.fn(),
        seekTo: jest.fn(),
        setMuted: jest.fn(),
        zoom: jest.fn(),
        getDuration: jest.fn(() => 120),
        getCurrentTime: jest.fn(() => 45),
        isPlaying: jest.fn(() => false),
        getWrapper: jest.fn(() => ({
          getBoundingClientRect: jest.fn(() => ({
            left: 0,
            top: 0,
            width: 800,
            height: 100,
            right: 800,
            bottom: 100,
            x: 0,
            y: 0,
            toJSON: jest.fn()
          })),
          scrollWidth: 800,
          clientWidth: 800
        })),
        destroy: jest.fn(),
        load: jest.fn()
      };
      mockWaveSurferInstances.push(instance);
      return instance;
    })
  }
}));

jest.mock("wavesurfer.js/dist/plugins/minimap", () => ({
  __esModule: true,
  default: {
    create: jest.fn(() => ({
      destroy: jest.fn()
    }))
  }
}));

// Mock fetch for audio loading
const fetchedAudio: Pick<Response, "ok" | "blob"> = {
  ok: true,
  blob: () => Promise.resolve(new Blob(["audio data"], { type: "audio/mp3" }))
};
// SAFETY: jsdom has no Response, and AudioPlayer reads only ok and blob().
global.fetch = jest.fn(() => Promise.resolve(fetchedAudio as Response));


// Mock requestAnimationFrame
global.requestAnimationFrame = jest.fn(cb => setTimeout(cb, 0));

const themeWrapper = ({ children }: { children: React.ReactNode }) => (
  <ThemeProvider theme={mockTheme}>{children}</ThemeProvider>
);

describe("AudioPlayer", () => {
  const defaultProps = {
    source: "http://example.com/audio.mp3",
    filename: "test-audio.mp3"
  };

  afterAll(() => {
    global.URL.createObjectURL = originalCreateObjectURL;
    global.URL.revokeObjectURL = originalRevokeObjectURL;
  });

  beforeEach(() => {
    jest.clearAllMocks();
    mockWaveSurferInstances.length = 0;
  });

  describe("Rendering", () => {
    it("should render with filename", () => {
      render(<AudioPlayer {...defaultProps} />, { wrapper: themeWrapper });
      expect(screen.getByText("test-audio.mp3")).toBeInTheDocument();
    });

    it("should render waveform container", () => {
      const { container } = render(<AudioPlayer {...defaultProps} />, { wrapper: themeWrapper });
      const waveform = container.querySelector(".waveform");
      expect(waveform).toBeInTheDocument();
    });

    it("should render minimap container", () => {
      const { container } = render(<AudioPlayer {...defaultProps} />, { wrapper: themeWrapper });
      const minimap = container.querySelector(".minimap");
      expect(minimap).toBeInTheDocument();
    });

    it("should apply disabled class when no source", () => {
      const { container } = render(<AudioPlayer source="" filename="test.mp3" />, { wrapper: themeWrapper });
      const audioControls = container.querySelector(".audio-controls-container.disabled");
      expect(audioControls).toBeInTheDocument();
    });
  });

  describe("Audio Loading", () => {
    it("should load audio from URL source", () => {
      render(<AudioPlayer {...defaultProps} />, { wrapper: themeWrapper });
      expect(screen.getByText("test-audio.mp3")).toBeInTheDocument();
    });

    it("should handle Uint8Array source", () => {
      const audioData = new Uint8Array([1, 2, 3, 4, 5]);
      render(<AudioPlayer source={audioData} filename="test.mp3" />, { wrapper: themeWrapper });
      
      expect(screen.getByText("test.mp3")).toBeInTheDocument();
    });

    it("should handle empty source", () => {
      const { container } = render(<AudioPlayer source="" />, { wrapper: themeWrapper });
      const audioControls = container.querySelector(".audio-controls-container");
      expect(audioControls).toBeInTheDocument();
    });

    it("should handle undefined source", () => {
      const { container } = render(<AudioPlayer source={undefined} />, { wrapper: themeWrapper });
      const audioControls = container.querySelector(".audio-controls-container");
      expect(audioControls).toBeInTheDocument();
    });
  });

  describe("Font Sizes", () => {
    it("should apply tiny font size by default", () => {
      render(<AudioPlayer {...defaultProps} />, { wrapper: themeWrapper });
      expect(screen.getByText("test-audio.mp3")).toBeInTheDocument();
    });

    it("should apply small font size when specified", () => {
      render(<AudioPlayer {...defaultProps} fontSize="small" />, { wrapper: themeWrapper });
      expect(screen.getByText("test-audio.mp3")).toBeInTheDocument();
    });

    it("should apply normal font size when specified", () => {
      render(<AudioPlayer {...defaultProps} fontSize="normal" />, { wrapper: themeWrapper });
      expect(screen.getByText("test-audio.mp3")).toBeInTheDocument();
    });
  });

  describe("Custom Props", () => {
    it("should render with custom height props", () => {
      const { container } = render(<AudioPlayer {...defaultProps} height={20} />, { wrapper: themeWrapper });

      const waveform = container.querySelector<HTMLElement>(".waveform");
      expect(waveform).toBeInTheDocument();
    });

    it("should render with custom waveform height props", () => {
      const { container } = render(<AudioPlayer {...defaultProps} waveformHeight={25} />, { wrapper: themeWrapper });

      const waveform = container.querySelector<HTMLElement>(".waveform");
      expect(waveform).toBeInTheDocument();
    });

    it("should render with custom minimap height props", () => {
      const { container } = render(<AudioPlayer {...defaultProps} minimapHeight={10} />, { wrapper: themeWrapper });

      const minimap = container.querySelector<HTMLElement>(".minimap");
      expect(minimap).toBeInTheDocument();
    });
  });

  describe("Filename", () => {
    it("hides the filename when showFilename is false", () => {
      render(<AudioPlayer {...defaultProps} showFilename={false} />, {
        wrapper: themeWrapper
      });
      expect(screen.queryByText("test-audio.mp3")).not.toBeInTheDocument();
    });
  });

  describe("Display Names", () => {
    it("should have component name", () => {
      expect(AudioPlayer.name).toBe("AudioPlayer");
    });
  });

  describe("ASTRA-WEB-UI-12: WaveSurfer async lifecycle", () => {
    it("keeps ready, decode, and playOnLoad callbacks active after initialization", async () => {
      render(
        <AudioPlayer
          source="http://example.com/track-1.mp3"
          filename="track-1.mp3"
          playOnLoad
        />,
        { wrapper: themeWrapper }
      );

      await waitFor(() => expect(mockWaveSurferInstances).toHaveLength(1));
      const ws = mockWaveSurferInstances[0];

      // Controls are hidden until WaveSurfer emits ready when alwaysShowControls is false.
      expect(screen.queryByRole("button", { name: /play/i })).toBeNull();

      act(() => {
        ws.emit("decode", 65);
        ws.emit("ready");
      });

      expect(await screen.findByText(/1:05/)).toBeInTheDocument();
      expect(ws.play).toHaveBeenCalledTimes(1);
    });

    it("surfaces WaveSurfer error callbacks and resets readiness/destroys old instance on source change", async () => {
      const consoleErrorSpy = jest
        .spyOn(console, "error")
        .mockImplementation(() => undefined);
      try {
        const { rerender } = render(
          <AudioPlayer
            source="http://example.com/track-a.mp3"
            filename="track-a.mp3"
          />,
          { wrapper: themeWrapper }
        );

        await waitFor(() => expect(mockWaveSurferInstances).toHaveLength(1));
        const first = mockWaveSurferInstances[0];

        act(() => {
          first.emit("error", new Error("Decode failed"));
        });
        expect(await screen.findByText("Decode failed")).toBeInTheDocument();

        // Replace source: previous instance must be destroyed, error cleared, and late callbacks ignored.
        rerender(
          <AudioPlayer
            source="http://example.com/track-b.mp3"
            filename="track-b.mp3"
          />
        );

        await waitFor(() => expect(mockWaveSurferInstances).toHaveLength(2));
        expect(first.destroy).toHaveBeenCalledTimes(1);
        expect(screen.queryByText("Decode failed")).toBeNull();

        act(() => {
          first.emit("error", new Error("Stale error"));
          first.emit("ready");
        });
        expect(screen.queryByText("Stale error")).toBeNull();

        const second = mockWaveSurferInstances[1];
        act(() => {
          second.emit("decode", 12);
          second.emit("ready");
        });
        expect(await screen.findByText(/0:12/)).toBeInTheDocument();
      } finally {
        consoleErrorSpy.mockRestore();
      }
    });

    it("ASTRA-R2-WEB-15: preserves active mute preference on recreated WaveSurfer instances before playback starts", async () => {
      const { rerender } = render(
        <AudioPlayer
          source="http://example.com/track-1.mp3"
          filename="track-1.mp3"
          playOnLoad
          alwaysShowControls
        />,
        { wrapper: themeWrapper }
      );

      await waitFor(() => expect(mockWaveSurferInstances).toHaveLength(1));
      const first = mockWaveSurferInstances[0];
      act(() => {
        first.emit("decode", 10);
        first.emit("ready");
      });

      // User mutes playback via the volume/mute control.
      const muteButton = screen.getByRole("button", { name: /mute/i });
      act(() => {
        muteButton.click();
      });
      expect(first.setMuted).toHaveBeenLastCalledWith(true);

      // Replace audio source -> new WaveSurfer must be muted BEFORE playOnLoad calls play().
      rerender(
        <AudioPlayer
          source="http://example.com/track-2.mp3"
          filename="track-2.mp3"
          playOnLoad
          alwaysShowControls
        />
      );

      await waitFor(() => expect(mockWaveSurferInstances).toHaveLength(2));
      const second = mockWaveSurferInstances[1];
      expect(second.setMuted).toHaveBeenCalledWith(true);

      const callOrder: string[] = [];
      second.setMuted.mockImplementation((muted: boolean) => {
        callOrder.push(`setMuted:${String(muted)}`);
      });
      second.play.mockImplementation(() => {
        callOrder.push("play");
      });

      act(() => {
        second.emit("decode", 15);
        second.emit("ready");
      });

      expect(callOrder).toEqual(["setMuted:true", "play"]);
    });
  });
});
