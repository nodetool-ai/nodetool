import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { ThemeProvider } from "@mui/material/styles";
import mockTheme from "../../../__mocks__/themeMock";
import { HoverVideoPreview } from "../HoverVideoPreview";
import {
  MediaThumbnail,
  mediaKindFromContentType
} from "../MediaThumbnail";
import { resetVideoThumbnailProbes } from "../../../hooks/useVideoThumbnail";
import { asResolvedMediaUrl } from "../../../utils/resolveMediaUri";

jest.mock("../../../trpc/client", () => ({
  trpcClient: {
    assets: {
      ensureThumbnail: {
        mutate: jest.fn(() => Promise.resolve({ status: "failed", thumb_url: null }))
      }
    }
  }
}));

jest.mock("../../../hooks/useResolvedMediaUri", () => ({
  useResolvedMedia: (locator: unknown) => ({
    url: typeof locator === "string" ? locator : undefined,
    thumbUrl: undefined,
    contentType: undefined,
    pending: false
  }),
  useResolvedMediaUri: (locator: unknown) =>
    typeof locator === "string" ? locator : undefined,
  useResolvedThumbnailUri: (locator: unknown) =>
    typeof locator === "string" ? locator : undefined
}));

const wrap = (ui: React.ReactElement) =>
  render(<ThemeProvider theme={mockTheme}>{ui}</ThemeProvider>);

describe("mediaKindFromContentType", () => {
  it("maps MIME prefixes to a renderer family", () => {
    expect(mediaKindFromContentType("image/png")).toBe("image");
    expect(mediaKindFromContentType("video/mp4")).toBe("video");
    expect(mediaKindFromContentType("audio/wav")).toBe("audio");
    expect(mediaKindFromContentType("application/pdf")).toBe("other");
    expect(mediaKindFromContentType(undefined)).toBe("other");
  });
});

describe("MediaThumbnail", () => {
  beforeEach(() => {
    resetVideoThumbnailProbes();
  });

  it("renders an image asset from its thumbnail URL", () => {
    wrap(
      <MediaThumbnail
        alt="Cat"
        asset={{
          content_type: "image/png",
          thumb_url: "https://x/thumb.jpg",
          get_url: "https://x/full.png"
        }}
      />
    );
    expect(screen.getByAltText("Cat")).toHaveAttribute(
      "src",
      "https://x/thumb.jpg"
    );
  });

  it("falls back to the full URL when an image has no thumbnail", () => {
    wrap(
      <MediaThumbnail
        alt="Cat"
        asset={{ content_type: "image/png", get_url: "https://x/full.png" }}
      />
    );
    expect(screen.getByAltText("Cat")).toHaveAttribute(
      "src",
      "https://x/full.png"
    );
  });

  it("shows a video poster, never the video file as an image", () => {
    wrap(
      <MediaThumbnail
        alt="Clip"
        asset={{
          content_type: "video/mp4",
          thumb_url: "https://x/poster.jpg",
          get_url: "https://x/clip.mp4"
        }}
      />
    );
    expect(screen.getByAltText("Clip")).toHaveAttribute(
      "src",
      "https://x/poster.jpg"
    );
  });

  it("falls back to an icon tile for a video without a poster", () => {
    wrap(
      <MediaThumbnail
        alt="Clip"
        asset={{ content_type: "video/mp4", get_url: "https://x/clip.mp4" }}
      />
    );
    expect(screen.getByRole("img", { name: "Clip" })).toBeInTheDocument();
    expect(document.querySelector("img")).toBeNull();
  });

  it("uses an icon for audio unless interactive", () => {
    const { container, rerender } = wrap(
      <MediaThumbnail
        alt="Take"
        asset={{ content_type: "audio/wav", get_url: "https://x/a.wav" }}
      />
    );
    expect(container.querySelector("audio")).toBeNull();
    rerender(
      <ThemeProvider theme={mockTheme}>
        <MediaThumbnail
          interactive
          alt="Take"
          asset={{ content_type: "audio/wav", get_url: "https://x/a.wav" }}
        />
      </ThemeProvider>
    );
    expect(container.querySelector("audio")).toHaveAttribute(
      "src",
      "https://x/a.wav"
    );
  });

  it("renders the audio waveform thumbnail for non-interactive and interactive audio tiles", () => {
    const audioAsset = {
      id: "aud-1",
      content_type: "audio/wav",
      thumb_url: "https://x/a_thumb.jpg",
      get_url: "https://x/a.wav"
    };
    const { container, rerender } = wrap(
      <MediaThumbnail alt="Take" asset={audioAsset} />
    );
    expect(screen.getByAltText("Take")).toHaveAttribute(
      "src",
      "https://x/a_thumb.jpg"
    );
    expect(container.querySelector("audio")).toBeNull();

    rerender(
      <ThemeProvider theme={mockTheme}>
        <MediaThumbnail interactive alt="Take" asset={audioAsset} />
      </ThemeProvider>
    );
    expect(screen.getByAltText("Take")).toHaveAttribute(
      "src",
      "https://x/a_thumb.jpg"
    );
    const audioEl = container.querySelector("audio");
    expect(audioEl).toHaveAttribute("src", "https://x/a.wav");
    expect(audioEl).toHaveAttribute("preload", "none");
    // Managed hidden audio has no native controls bar at rest.
    expect(audioEl).not.toHaveAttribute("controls");
  });

  describe("interactive audio waveform player", () => {
    const mockPlay = jest.fn(() => Promise.resolve());
    const mockPause = jest.fn();
    let originalPlay: typeof HTMLMediaElement.prototype.play;
    let originalPause: typeof HTMLMediaElement.prototype.pause;

    beforeEach(() => {
      originalPlay = HTMLMediaElement.prototype.play;
      originalPause = HTMLMediaElement.prototype.pause;
      HTMLMediaElement.prototype.play = mockPlay;
      HTMLMediaElement.prototype.pause = mockPause;
      mockPlay.mockClear();
      mockPause.mockClear();
    });

    afterEach(() => {
      HTMLMediaElement.prototype.play = originalPlay;
      HTMLMediaElement.prototype.pause = originalPause;
    });

    it("toggles play/pause, renders waveform progress and click-to-seek, and isolates clicks from parent", () => {
      const parentClick = jest.fn();
      const audioAsset = {
        id: "aud-play-1",
        content_type: "audio/wav",
        thumb_url: "https://x/wave.jpg",
        get_url: "https://x/track.wav"
      };
      const { container, unmount } = wrap(
        <div onClick={parentClick}>
          <MediaThumbnail interactive alt="Voiceover" asset={audioAsset} />
        </div>
      );

      const audioEl = container.querySelector("audio") as HTMLAudioElement;
      const player = screen.getByTestId("audio-waveform-player");
      expect(player).toHaveAttribute("data-playing", "false");
      expect(screen.getByTestId("audio-waveform-baseline")).toBeInTheDocument();
      expect(screen.getByTestId("audio-waveform-badge")).toBeInTheDocument();
      expect(screen.queryByTestId("audio-waveform-progress")).toBeNull();

      // Play button toggles playback without bubbling to parent.
      const playBtn = screen.getByRole("button", { name: /Voiceover/ });
      expect(playBtn).toHaveAttribute("aria-pressed", "false");
      fireEvent.click(playBtn);
      expect(parentClick).not.toHaveBeenCalled();
      expect(mockPlay).toHaveBeenCalledTimes(1);
      expect(player).toHaveAttribute("data-playing", "true");
      expect(playBtn).toHaveAttribute("aria-pressed", "true");

      // Simulate duration + playback progress on the waveform.
      Object.defineProperty(audioEl, "duration", { configurable: true, value: 10 });
      Object.defineProperty(audioEl, "currentTime", {
        configurable: true,
        writable: true,
        value: 4
      });
      fireEvent.timeUpdate(audioEl);
      expect(screen.getByTestId("audio-waveform-progress")).toHaveStyle({
        width: "40%"
      });
      expect(screen.getByTestId("audio-waveform-playhead")).toHaveStyle({
        left: "40%"
      });

      // Click-to-seek on waveform updates currentTime and progress without bubbling.
      jest.spyOn(player, "getBoundingClientRect").mockReturnValue({
        left: 100,
        top: 0,
        width: 200,
        height: 100,
        right: 300,
        bottom: 100,
        x: 100,
        y: 0,
        toJSON: () => ({})
      });
      fireEvent.click(player, { clientX: 250 });
      expect(parentClick).not.toHaveBeenCalled();
      expect(audioEl.currentTime).toBe(7.5);
      expect(screen.getByTestId("audio-waveform-progress")).toHaveStyle({
        width: "75%"
      });

      // Unmount pauses active playback cleanly.
      unmount();
      expect(mockPause).toHaveBeenCalled();
    });

    it("handles unknown/NaN/Infinity durations and error events safely", () => {
      const { container } = wrap(
        <MediaThumbnail
          interactive
          alt="Stream"
          asset={{
            id: "aud-nan",
            content_type: "audio/wav",
            thumb_url: "https://x/w.jpg",
            get_url: "https://x/s.wav"
          }}
        />
      );
      const audioEl = container.querySelector("audio") as HTMLAudioElement;
      const player = screen.getByTestId("audio-waveform-player");

      Object.defineProperty(audioEl, "duration", {
        configurable: true,
        value: Number.NaN
      });
      Object.defineProperty(audioEl, "currentTime", {
        configurable: true,
        writable: true,
        value: 0
      });
      fireEvent.loadedMetadata(audioEl);
      jest.spyOn(player, "getBoundingClientRect").mockReturnValue({
        left: 0,
        top: 0,
        width: 100,
        height: 50,
        right: 100,
        bottom: 50,
        x: 0,
        y: 0,
        toJSON: () => ({})
      });
      fireEvent.click(player, { clientX: 50 });
      expect(audioEl.currentTime).toBe(0);

      fireEvent.click(screen.getByRole("button", { name: /Stream/ }));
      expect(player).toHaveAttribute("data-playing", "true");
      fireEvent.error(audioEl);
      expect(player).toHaveAttribute("data-playing", "false");
    });
  });

  describe("playVideoOnHover", () => {
    const mockPlay = jest.fn(() => Promise.resolve());
    const mockPause = jest.fn();
    let originalPlay: typeof HTMLMediaElement.prototype.play;
    let originalPause: typeof HTMLMediaElement.prototype.pause;
    const originalMatchMedia = window.matchMedia;

    beforeEach(() => {
      originalPlay = HTMLMediaElement.prototype.play;
      originalPause = HTMLMediaElement.prototype.pause;
      HTMLMediaElement.prototype.play = mockPlay;
      HTMLMediaElement.prototype.pause = mockPause;
      mockPlay.mockClear();
      mockPause.mockClear();
      window.matchMedia = jest.fn().mockImplementation(() => ({
        matches: false
      })) as unknown as typeof window.matchMedia;
    });

    afterEach(() => {
      HTMLMediaElement.prototype.play = originalPlay;
      HTMLMediaElement.prototype.pause = originalPause;
      window.matchMedia = originalMatchMedia;
    });

    it("lazily mounts a muted video on hover (preferring ready proxy) and unmounts on leave", () => {
      const { container } = wrap(
        <MediaThumbnail
          alt="Clip"
          playVideoOnHover
          asset={{
            id: "vid-1",
            content_type: "video/mp4",
            thumb_url: "https://x/poster.jpg",
            get_url: "https://x/clip.mp4",
            proxy_status: "ready",
            proxy_url: "https://x/clip_proxy.mp4?v=1"
          }}
        />
      );
      expect(container.querySelector("video")).toBeNull();

      const tile = container.firstElementChild as HTMLElement;
      fireEvent.mouseEnter(tile);

      const video = container.querySelector("video") as HTMLVideoElement;
      expect(video).toBeTruthy();
      expect(video.getAttribute("src")).toBe("https://x/clip_proxy.mp4?v=1");
      expect(video.muted).toBe(true);
      expect(video.loop).toBe(true);
      expect(mockPlay).toHaveBeenCalledTimes(1);

      fireEvent.mouseLeave(tile);
      expect(mockPause).toHaveBeenCalledTimes(1);
      expect(container.querySelector("video")).toBeNull();
    });

    it("skips hover video on coarse pointers and offline videos", () => {
      window.matchMedia = jest.fn().mockImplementation((query: string) => ({
        matches: query.includes("pointer: coarse")
      })) as unknown as typeof window.matchMedia;

      const { container, rerender } = wrap(
        <MediaThumbnail
          alt="Clip"
          playVideoOnHover
          asset={{
            id: "vid-2",
            content_type: "video/mp4",
            thumb_url: "https://x/poster.jpg",
            get_url: "https://x/clip.mp4"
          }}
        />
      );
      fireEvent.mouseEnter(container.firstElementChild as HTMLElement);
      expect(container.querySelector("video")).toBeNull();

      window.matchMedia = jest.fn().mockImplementation(() => ({
        matches: false
      })) as unknown as typeof window.matchMedia;
      rerender(
        <ThemeProvider theme={mockTheme}>
          <MediaThumbnail
            alt="Clip"
            playVideoOnHover
            asset={{
              id: "vid-2",
              content_type: "video/mp4",
              thumb_url: "https://x/poster.jpg",
              get_url: "https://x/clip.mp4",
              offline: true
            }}
          />
        </ThemeProvider>
      );
      fireEvent.mouseEnter(container.firstElementChild as HTMLElement);
      expect(container.querySelector("video")).toBeNull();
    });
  });

  it("HoverVideoPreview forwards ref to the underlying video element", () => {
    const ref = React.createRef<HTMLVideoElement>();
    const url = asResolvedMediaUrl("https://x/clip.mp4")!;
    wrap(<HoverVideoPreview ref={ref} src={url} label="Preview" />);
    expect(ref.current).toBeInstanceOf(HTMLVideoElement);
  });

  it("falls back to the file icon for other types", () => {
    wrap(
      <MediaThumbnail
        alt="Report"
        asset={{ content_type: "application/pdf" }}
        icon={<span>PDF</span>}
      />
    );
    expect(screen.getByText("PDF")).toBeInTheDocument();
  });

  it("renders a locator through the resolving image", () => {
    wrap(
      <MediaThumbnail alt="Ref" locator="https://x/y.png" kind="image" />
    );
    expect(screen.getByAltText("Ref")).toHaveAttribute("src", "https://x/y.png");
  });

  it("keeps the aspect ratio and renders label and actions slots", () => {
    const { container } = wrap(
      <MediaThumbnail
        alt="Cat"
        aspectRatio="16/9"
        asset={{ content_type: "image/png", get_url: "https://x/a.png" }}
        label={<span>Caption</span>}
        actions={<button type="button">Remove</button>}
      />
    );
    expect(screen.getByText("Caption")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Remove" })).toBeInTheDocument();
    expect(container.firstElementChild).toHaveStyle({ aspectRatio: "16/9" });
  });

  it("renders high-contrast white audio waveform badge on a dark scrim and framed video fallback", () => {
    const { rerender } = wrap(
      <MediaThumbnail
        alt="Track"
        interactive
        asset={{
          content_type: "audio/mpeg",
          get_url: "https://x/track.mp3",
          thumb_url: "https://x/wave.png"
        }}
      />
    );
    const badge = screen.getByTestId("audio-waveform-badge");
    const badgeStyle = getComputedStyle(badge);
    expect(badgeStyle.color).not.toContain("undefined");
    expect(badgeStyle.backgroundColor).not.toContain("undefined");

    rerender(
      <ThemeProvider theme={mockTheme}>
        <MediaThumbnail
          alt="Unprocessed clip"
          asset={{ content_type: "video/mp4" }}
        />
      </ThemeProvider>
    );
    const fallback = screen.getByRole("img", { name: "Unprocessed clip" });
    expect(fallback.firstElementChild).not.toBeNull();
    const fallbackStyle = getComputedStyle(fallback);
    expect(fallbackStyle.backgroundImage).toContain("linear-gradient");
    expect(fallbackStyle.borderStyle).not.toBe("none");
  });

  it("renders a deterministic SVG waveform silhouette for audio tiles without a stored waveform thumbnail", () => {
    const { rerender, container } = wrap(
      <MediaThumbnail
        alt="podcast_episode_12.mp3"
        interactive
        asset={{
          id: "asset-audio-1",
          content_type: "audio/mpeg",
          get_url: "https://x/podcast.mp3",
          thumb_url: null
        }}
        label={<span>podcast_episode_12.mp3</span>}
      />
    );
    const svgA = screen.getByTestId("audio-waveform-fallback");
    const rectsA = Array.from(svgA.querySelectorAll("rect")).map((el) =>
      el.getAttribute("height")
    );
    expect(rectsA.length).toBeGreaterThan(20);
    expect(screen.getByTestId("audio-waveform-baseline")).toBeInTheDocument();
    expect(screen.getByText("podcast_episode_12.mp3")).toBeInTheDocument();
    const labelEl = container.querySelector(".media-thumbnail-label") as HTMLElement;
    expect(getComputedStyle(labelEl).backgroundImage).not.toContain("undefined");

    // Different asset seed generates a distinct waveform contour.
    rerender(
      <ThemeProvider theme={mockTheme}>
        <MediaThumbnail
          alt="voiceover_intro.mp3"
          interactive
          asset={{
            id: "asset-audio-2",
            content_type: "audio/mpeg",
            get_url: "https://x/voiceover.mp3",
            thumb_url: null
          }}
        />
      </ThemeProvider>
    );
    const svgB = screen.getByTestId("audio-waveform-fallback");
    const rectsB = Array.from(svgB.querySelectorAll("rect")).map((el) =>
      el.getAttribute("height")
    );
    expect(rectsB).not.toEqual(rectsA);

    // An explicit icon override (such as an error icon on a failed take) still renders instead of the silhouette.
    rerender(
      <ThemeProvider theme={mockTheme}>
        <MediaThumbnail
          alt="Failed take"
          asset={{ id: "asset-audio-3", content_type: "audio/mpeg", thumb_url: null }}
          icon={<span data-testid="custom-audio-icon">!</span>}
        />
      </ThemeProvider>
    );
    expect(screen.queryByTestId("audio-waveform-fallback")).toBeNull();
    expect(screen.getByTestId("custom-audio-icon")).toBeInTheDocument();
  });
});
