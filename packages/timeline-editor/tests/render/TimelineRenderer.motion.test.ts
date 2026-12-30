// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeClip, makeTrack } from "@nodetool-ai/timeline";

const {
  mockSetLayers,
  mockRender,
  mockFlush,
  mockDispose,
  mockAddFrame,
  mockCloseVideo,
  mockSeekVideo,
  textBitmap
} = vi.hoisted(() => ({
  mockSetLayers: vi.fn(),
  mockRender: vi.fn(),
  mockFlush: vi.fn().mockResolvedValue(undefined),
  mockDispose: vi.fn(),
  mockAddFrame: vi.fn().mockResolvedValue(undefined),
  mockCloseVideo: vi.fn(),
  mockSeekVideo: vi.fn().mockResolvedValue({ width: 1920, height: 1080 }),
  textBitmap: {
    width: 1920,
    height: 1080,
    close: vi.fn()
  }
}));

vi.mock("../../src/components/render/OffscreenVideoPool.js", () => ({
  OffscreenVideoPool: class {
    seek = mockSeekVideo;
    release = vi.fn();
    dispose = vi.fn();
  }
}));

vi.mock("../../src/components/preview/gpu/createCompositor.js", () => ({
  createCompositor: vi.fn().mockResolvedValue({
    backend: "canvas2d",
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
  })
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
    rasterize = vi.fn(() => textBitmap);
    windowOf = vi.fn();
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

import {
  createAnimationCompileCache,
  resolveAnimatedLayerProps
} from "@nodetool-ai/timeline/render";
import { renderTimeline } from "../../src/components/render/TimelineRenderer.js";

describe("renderTimeline motion", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("holds animated grain at the sequence fps when exporting at a higher fps", async () => {
    const track = makeTrack({ id: "titles", type: "overlay", index: 0 });
    const clip = makeClip({
      trackId: track.id,
      mediaType: "text",
      status: "generated",
      durationMs: 100,
      textStyle: { text: "Grain", fontSizePx: 96, color: "#ffffff" },
      effects: [{ id: "grain", type: "grain", enabled: true, amount: 0.25, animate: true }]
    });

    await renderTimeline({
      tracks: [track],
      clips: [clip],
      width: 1920,
      height: 1080,
      fps: 60,
      referenceFps: 24,
      durationMs: 100,
      resolveUrl: vi.fn().mockResolvedValue(undefined)
    });

    expect(mockSetLayers).toHaveBeenCalledTimes(6);
    [0, 0, 0, 1, 1, 2].forEach((seed, index) => {
      expect(mockSetLayers.mock.calls[index][0][0].effects).toEqual([
        expect.objectContaining({ type: "grain", seed })
      ]);
    });
  });

  it("samples authored motion for every exported frame", async () => {
    const track = makeTrack({ id: "titles", type: "overlay", index: 0 });
    const clip = makeClip({
      id: "title",
      trackId: track.id,
      name: "Motion title",
      mediaType: "text",
      sourceType: "imported",
      status: "generated",
      startMs: 0,
      durationMs: 1500,
      textStyle: {
        text: "Move",
        fontSizePx: 96,
        color: "#ffffff"
      },
      animations: [
        {
          id: "slide-in",
          role: "in",
          preset: "slide",
          durationMs: 1000,
          easing: "linear",
          params: { direction: "left", distance: 0.25 }
        }
      ]
    });

    const result = await renderTimeline({
      tracks: [track],
      clips: [clip],
      width: 1920,
      height: 1080,
      fps: 2,
      durationMs: 1500,
      resolveUrl: vi.fn().mockResolvedValue(undefined)
    });

    expect(result.mimeType).toBe("video/mp4");
    expect(result.bytes).toHaveLength(4);
    expect(mockSetLayers).toHaveBeenCalledTimes(3);
    expect(mockAddFrame).toHaveBeenCalledTimes(3);

    const expectedCache = createAnimationCompileCache();
    const baseLayer = {
      clip,
      transform: clip.transform,
      opacity: clip.opacity ?? 1
    };
    [0, 500, 1000].forEach((timeMs, index) => {
      const expected = resolveAnimatedLayerProps(
        baseLayer,
        timeMs,
        { width: 1920, height: 1080 },
        expectedCache
      );
      expect(mockSetLayers.mock.calls[index][0][0]).toEqual(
        expect.objectContaining({
          id: "t:title",
          opacity: expected.opacity,
          transform: expected.transform
        })
      );
    });
    expect(mockRender).toHaveBeenCalledTimes(3);
    expect(mockFlush).toHaveBeenCalledTimes(3);
    expect(mockCloseVideo).toHaveBeenCalled();
    expect(mockDispose).toHaveBeenCalled();
  });

  it("composites one instant per sample when motion blur is on", async () => {
    const track = makeTrack({ id: "titles", type: "overlay", index: 0 });
    const clip = makeClip({
      id: "title",
      trackId: track.id,
      name: "Motion title",
      mediaType: "text",
      sourceType: "imported",
      status: "generated",
      startMs: 0,
      durationMs: 1500,
      textStyle: { text: "Move", fontSizePx: 96, color: "#ffffff" },
      animations: [
        {
          id: "slide-in",
          role: "in",
          preset: "slide",
          durationMs: 1000,
          easing: "linear",
          params: { direction: "left", distance: 0.25 }
        }
      ]
    });

    const samplesPerFrame = 4;
    await renderTimeline({
      tracks: [track],
      clips: [clip],
      width: 1920,
      height: 1080,
      fps: 2,
      durationMs: 1500,
      resolveUrl: vi.fn().mockResolvedValue(undefined),
      motionBlur: { samplesPerFrame, shutterAngle: 180 }
    });

    // Three frames, four instants each — and still three encoded frames, since
    // the samples are averaged rather than emitted.
    expect(mockSetLayers).toHaveBeenCalledTimes(3 * samplesPerFrame);
    expect(mockAddFrame).toHaveBeenCalledTimes(3);

    // At 2fps a frame is 500ms and a 180-degree shutter is open for 250 of
    // them, so the four instants sit at the midpoints of that window's
    // quarters: 31.25ms, 93.75ms, 156.25ms and 218.75ms into the frame.
    const cache = createAnimationCompileCache();
    const baseLayer = {
      clip,
      transform: clip.transform,
      opacity: clip.opacity ?? 1
    };
    [31.25, 93.75, 156.25, 218.75].forEach((timeMs, index) => {
      const expected = resolveAnimatedLayerProps(
        baseLayer,
        timeMs,
        { width: 1920, height: 1080 },
        cache
      );
      expect(mockSetLayers.mock.calls[index][0][0]).toEqual(
        expect.objectContaining({ transform: expected.transform })
      );
    });
  });

  it("samples only frames containing a clip with motion blur", async () => {
    const track = makeTrack({ id: "titles", type: "overlay", index: 0 });
    const future = makeClip({
      id: "future",
      trackId: track.id,
      mediaType: "text",
      sourceType: "imported",
      status: "generated",
      startMs: 1000,
      durationMs: 500,
      textStyle: { text: "Later", fontSizePx: 96, color: "#ffffff" },
      motionBlur: { samplesPerFrame: 4, shutterAngle: 180 }
    });

    await renderTimeline({
      tracks: [track], clips: [future], width: 1920, height: 1080,
      fps: 2, durationMs: 1500,
      resolveUrl: vi.fn().mockResolvedValue(undefined)
    });

    expect(mockSetLayers).toHaveBeenCalledTimes(6);
    expect(mockAddFrame).toHaveBeenCalledTimes(3);
  });

  it("samples trimmed video and its matte at each motion-blur source time", async () => {
    const track = makeTrack({ id: "picture", type: "video", index: 0 });
    const clip = makeClip({
      id: "shot",
      trackId: track.id,
      mediaType: "video",
      sourceType: "imported",
      status: "generated",
      startMs: 0,
      durationMs: 500,
      inPointMs: 500,
      speedMultiplier: 2,
      currentAssetId: "picture-asset",
      generatedMatte: {
        assetId: "matte-asset",
        sourceAssetId: "picture-asset",
        sourceRange: { fromMs: 0, toMs: 5000 },
        settings: { fixture: "matte" },
        status: "ready"
      },
      motionBlur: { samplesPerFrame: 2, shutterAngle: 180 }
    });

    await renderTimeline({
      tracks: [track], clips: [clip], width: 1920, height: 1080,
      fps: 2, durationMs: 500,
      resolveUrl: async (assetId) => `http://x/${assetId}.mp4`
    });

    const calls = mockSeekVideo.mock.calls.map(([clipId, url, timeSec]) => ({ clipId, url, timeSec }));
    expect(calls).toHaveLength(4);
    expect(calls.map(({ url }) => url).sort()).toEqual([
      "http://x/matte-asset.mp4", "http://x/matte-asset.mp4",
      "http://x/picture-asset.mp4", "http://x/picture-asset.mp4"
    ]);
    expect(calls.every(({ clipId }) => clipId === "shot")).toBe(true);
    expect(calls.map(({ timeSec }) => timeSec).sort()).toEqual([0.625, 0.625, 0.875, 0.875]);
  });
});
