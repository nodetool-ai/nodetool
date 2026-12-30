// @vitest-environment jsdom
/**
 * The export on the WebGPU backend: a device loss or validation error fails
 * the export instead of encoding the remaining frames frozen or blank, and
 * text rasterizes only the window it draws in, as the preview does.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeClip, makeTrack } from "@nodetool-ai/timeline";

const {
  mockSetLayers,
  mockRender,
  mockFlush,
  mockDispose,
  mockAddFrame,
  mockCloseVideo,
  mockSeekVideo,
  mockTextRasterize,
  failureState
} = vi.hoisted(() => {
  const textBitmap = {
    width: 1920,
    height: 1080,
    close: vi.fn()
  };
  return {
    mockSetLayers: vi.fn(),
    mockRender: vi.fn(),
    mockFlush: vi.fn().mockResolvedValue(undefined),
    mockDispose: vi.fn(),
    mockAddFrame: vi.fn().mockResolvedValue(undefined),
    mockCloseVideo: vi.fn(),
    mockSeekVideo: vi.fn().mockResolvedValue({ width: 1920, height: 1080 }),
    mockTextRasterize: vi.fn((..._args: unknown[]) => textBitmap),
    failureState: {
      reportFailure: undefined as ((failure: { stage: string; error: unknown }) => void) | undefined
    }
  };
});

vi.mock("../../src/components/render/OffscreenVideoPool.js", () => ({
  OffscreenVideoPool: class {
    seek = mockSeekVideo;
    release = vi.fn();
    dispose = vi.fn();
  }
}));

vi.mock("../../src/components/preview/gpu/createCompositor.js", () => ({
  createCompositor: vi.fn(
    async (
      _canvas: unknown,
      onFailure?: (failure: { stage: string; error: unknown }) => void
    ) => {
      failureState.reportFailure = onFailure;
      return {
        backend: "webgpu",
        init: { ok: true },
        compositor: {
          resize: vi.fn(),
          setReferenceSize: vi.fn(),
          setAlpha: vi.fn(),
          setLayers: mockSetLayers,
          render: mockRender,
          flush: mockFlush,
          dispose: mockDispose
        }
      };
    }
  )
}));

vi.mock("mediabunny", () => {
  class BufferTarget {
    buffer = new ArrayBuffer(4);
  }

  class Output {
    target: BufferTarget;

    constructor({ target }: { target: BufferTarget }) {
      this.target = target;
    }

    addVideoTrack() {}
    addAudioTrack() {}
    async start() {}
    async finalize() {}
  }

  class CanvasSource {
    add = mockAddFrame;
    close = mockCloseVideo;
  }

  return {
    BufferTarget,
    StreamTarget: class {},
    Output,
    CanvasSource,
    Mp4OutputFormat: class {},
    WebMOutputFormat: class {},
    AudioBufferSource: class {},
    Quality: class {},
    QUALITY_HIGH: 1,
    QUALITY_MEDIUM: 1
  };
});

vi.mock("../../src/components/render/renderAudio.js", () => ({
  renderTimelineAudio: vi.fn().mockResolvedValue(null)
}));

vi.mock("../../src/components/preview/textRender.js", () => ({
  TextRasterizer: class {
    rasterize = mockTextRasterize;
    windowOf = () => ({ x: 64, y: 32, width: 640, height: 128 });
    dispose = vi.fn();
  }
}));

vi.mock("../../src/components/preview/captionRender.js", () => ({
  CaptionRasterizer: class {
    rasterize = vi.fn();
    dispose = vi.fn();
  }
}));

vi.mock("../../src/components/preview/shapeRender.js", () => ({
  ShapeRasterizer: class {
    rasterize = vi.fn();
    windowOf = vi.fn();
    dispose = vi.fn();
  }
}));

import { renderTimeline } from "../../src/components/render/TimelineRenderer.js";

function titleClip() {
  const track = makeTrack({ id: "titles", type: "overlay", index: 0 });
  const clip = makeClip({
    id: "title",
    trackId: track.id,
    mediaType: "text",
    sourceType: "imported",
    status: "generated",
    startMs: 0,
    durationMs: 1500,
    textStyle: { text: "Hold", fontSizePx: 96, color: "#ffffff" }
  });
  return { track, clip };
}

describe("renderTimeline with WebGPU", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    failureState.reportFailure = undefined;
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each(["gpu-device-lost", "gpu-validation"])(
    "fails the export on %s",
    async (stage) => {
      mockRender.mockImplementationOnce(() => {
        failureState.reportFailure?.({ stage, error: new Error("GPU gone") });
      });
      const { track, clip } = titleClip();
      await expect(
        renderTimeline({
          tracks: [track],
          clips: [clip],
          width: 1920,
          height: 1080,
          fps: 2,
          durationMs: 1500,
          resolveUrl: vi.fn().mockResolvedValue(undefined)
        })
      ).rejects.toThrow(/GPU gone/);
      expect(mockAddFrame).not.toHaveBeenCalled();
      expect(mockDispose).toHaveBeenCalled();
    }
  );

  it("passes a failure handler to the compositor", async () => {
    const { track, clip } = titleClip();
    await renderTimeline({
      tracks: [track],
      clips: [clip],
      width: 1920,
      height: 1080,
      fps: 2,
      durationMs: 1500,
      resolveUrl: vi.fn().mockResolvedValue(undefined)
    });
    expect(failureState.reportFailure).toBeInstanceOf(Function);
    expect(mockAddFrame).toHaveBeenCalledTimes(3);
  });

  it("passes the decoded VideoFrame directly to the compositor", async () => {
    class DecodedFrame {
      constructor(readonly displayWidth: number, readonly displayHeight: number) {}
    }
    Object.defineProperty(globalThis, "VideoFrame", { configurable: true, value: DecodedFrame });
    const frame = new DecodedFrame(64, 32);
    const closed = new DecodedFrame(0, 0);
    mockSeekVideo.mockResolvedValueOnce(frame).mockResolvedValueOnce(closed);
    const track = makeTrack({ id: "picture", type: "video", index: 0 });
    const clip = makeClip({
      id: "video",
      trackId: track.id,
      currentAssetId: "video-asset",
      mediaType: "video",
      sourceType: "imported",
      status: "generated",
      startMs: 0,
      durationMs: 1000
    });
    try {
      await renderTimeline({
        tracks: [track],
        clips: [clip],
        width: 64,
        height: 32,
        fps: 2,
        durationMs: 1000,
        resolveUrl: async () => "blob:clip"
      });
      expect(mockSetLayers.mock.calls[0][0][0].source).toBe(frame);
      expect(mockSetLayers.mock.calls[1][0]).toEqual([]);
    } finally {
      Reflect.deleteProperty(globalThis, "VideoFrame");
    }
  });

  it("rasterizes text into a window of the frame", async () => {
    const { track, clip } = titleClip();
    await renderTimeline({
      tracks: [track],
      clips: [clip],
      width: 1920,
      height: 1080,
      fps: 2,
      durationMs: 500,
      resolveUrl: vi.fn().mockResolvedValue(undefined)
    });
    const margin = mockTextRasterize.mock.calls[0][5];
    expect(typeof margin).toBe("number");
    expect(mockSetLayers.mock.calls[0][0][0]).toEqual(
      expect.objectContaining({
        sourceWindow: { x: 64, y: 32, frameWidth: 1920, frameHeight: 1080 }
      })
    );
  });
});
