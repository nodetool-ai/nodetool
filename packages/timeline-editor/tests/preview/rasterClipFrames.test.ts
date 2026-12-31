// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_MODEL3D_STYLE, makeClip } from "@nodetool-ai/timeline";

import type { Model3DFrameRequest } from "../../src/components/Tracks/model3dClipFrames.js";
import { BitmapFrameScope } from "../../src/components/preview/BitmapFrameScope.js";

const {
  setLayers,
  render,
  dispose,
  releaseBitmapPin,
  rasterizedBitmap,
  resolveAnimatedLayerProps,
  model3dCanvas,
  drawModel3DClipFrames
} = vi.hoisted(() => {
  const bitmap = {
    width: 1920,
    height: 1080,
    close: vi.fn()
  };
  const canvas = { width: 320, height: 180 } as unknown as OffscreenCanvas;
  return {
    setLayers: vi.fn(),
    render: vi.fn(),
    dispose: vi.fn(),
    releaseBitmapPin: vi.fn(),
    rasterizedBitmap: bitmap,
    resolveAnimatedLayerProps: vi.fn(
      (layer: { opacity: number }, timelineTimeMs: number) => ({
        opacity: layer.opacity,
        transform: {
          position: { x: timelineTimeMs, y: 0 },
          scale: { x: 1, y: 1 },
          rotation: 0,
          anchor: { x: 0.5, y: 0.5 }
        }
      })
    ),
    model3dCanvas: canvas,
    drawModel3DClipFrames: vi.fn(
      async (
        _clip: unknown,
        frames: readonly Model3DFrameRequest[],
        _size: unknown,
        draw: (c: OffscreenCanvas, index: number) => unknown
      ) => frames.map((_frame, index) => draw(canvas, index))
    )
  };
});

const rasterizeText = vi.fn((...args: unknown[]) => {
  const scope = args[4];
  if (scope instanceof BitmapFrameScope) {
    scope.pin(rasterizedBitmap as unknown as ImageBitmap, releaseBitmapPin);
  }
  return rasterizedBitmap;
});

vi.mock("../../src/components/preview/gpu/canvas2dCompositor.js", () => ({
  Canvas2DCompositor: class {
    init = vi.fn().mockResolvedValue({ ok: true });
    resize = vi.fn();
    setReferenceSize = vi.fn();
    setLayers = setLayers;
    render = render;
    dispose = dispose;
  }
}));

vi.mock("@nodetool-ai/timeline/render", () => ({
  createAnimationCompileCache: vi.fn(() => new Map()),
  resolveAnimatedLayerProps,
  resolveTextStaggerContext: vi.fn(() => null)
}));

vi.mock("../../src/components/preview/textRender.js", () => ({
  TextRasterizer: class {
    rasterize = (...args: unknown[]) => rasterizeText(...args);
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

vi.mock("../../src/components/Tracks/model3dClipFrames.js", () => ({
  drawModel3DClipFrames: (...args: unknown[]) =>
    (drawModel3DClipFrames as unknown as (...a: unknown[]) => unknown)(...args),
  model3dSourceTimeSec: (_clip: unknown, timelineTimeMs: number) =>
    timelineTimeMs / 1000
}));

import { renderRasterClipFrames } from "../../src/components/preview/rasterClipFrames.js";

describe("renderRasterClipFrames", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue(
      "data:image/jpeg;base64,frame"
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("renders every requested animated text frame through the compositor", async () => {
    const clip = makeClip({
      id: "title-1",
      trackId: "overlay-1",
      name: "Title",
      mediaType: "text",
      sourceType: "imported",
      startMs: 1000,
      durationMs: 2000,
      opacity: 0.8,
      textStyle: {
        text: "Motion",
        fontSizePx: 96,
        color: "#ffffff"
      }
    });

    const frames = await renderRasterClipFrames(
      clip,
      [1000, 1500],
      320,
      1920,
      1080
    );

    expect(rasterizeText).toHaveBeenCalledWith(
      clip.textStyle,
      1920,
      1080,
      undefined,
      expect.any(Object)
    );
    expect(resolveAnimatedLayerProps).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ clip, opacity: 0.8 }),
      1000,
      { width: 1920, height: 1080, fps: 30 },
      expect.any(Map)
    );
    expect(resolveAnimatedLayerProps).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ clip, opacity: 0.8 }),
      1500,
      { width: 1920, height: 1080, fps: 30 },
      expect.any(Map)
    );
    expect(setLayers).toHaveBeenCalledTimes(2);
    expect(render).toHaveBeenCalledTimes(2);
    expect(frames).toEqual([
      {
        width: 320,
        height: 180,
        dataUrl: "data:image/jpeg;base64,frame"
      },
      {
        width: 320,
        height: 180,
        dataUrl: "data:image/jpeg;base64,frame"
      }
    ]);
    expect(dispose).toHaveBeenCalled();
  });

  it("releases a rasterized frame pin when compositing throws", async () => {
    const clip = makeClip({
      id: "title-failure",
      trackId: "overlay-1",
      name: "Title",
      mediaType: "text",
      sourceType: "imported",
      durationMs: 1000,
      textStyle: { text: "Failure", fontSizePx: 72, color: "#ffffff" }
    });
    render.mockImplementationOnce(() => {
      throw new Error("compositor failed");
    });

    await expect(
      renderRasterClipFrames(clip, [0], 320, 1920, 1080)
    ).rejects.toThrow("compositor failed");
    expect(releaseBitmapPin).toHaveBeenCalledTimes(1);
  });

  it("composites a 3D clip's session frames, one data URL per time", async () => {
    // T4 left `model3d` throwing here on purpose; `ui_timeline_get_clip_frames`
    // now returns real frames for one, so the throw must be gone.
    const clip = makeClip({
      id: "cube-1",
      trackId: "overlay-1",
      name: "Cube",
      mediaType: "model3d",
      sourceType: "imported",
      status: "generated",
      currentAssetId: "glb-1",
      startMs: 1000,
      durationMs: 4000,
      model3dStyle: DEFAULT_MODEL3D_STYLE
    });

    const frames = await renderRasterClipFrames(
      clip,
      [1000, 3000],
      320,
      1920,
      1080
    );

    expect(frames).toEqual([
      { width: 320, height: 180, dataUrl: "data:image/jpeg;base64,frame" },
      { width: 320, height: 180, dataUrl: "data:image/jpeg;base64,frame" }
    ]);
    // One request per timecode, at the clip's own glTF clock and rendered at
    // the output size rather than the full sequence.
    const call = drawModel3DClipFrames.mock.calls[0];
    expect(call[1].map((frame) => frame.timeSec)).toEqual([1, 3]);
    expect(call[2]).toEqual({ width: 320, height: 180 });
    expect(model3dCanvas.width).toBe(320);
    // Each frame goes through the compositor as a canvas source, so the clip's
    // transform, opacity and effects apply the way they do to any other layer.
    expect(setLayers).toHaveBeenCalledTimes(2);
    expect(render).toHaveBeenCalledTimes(2);
    expect(dispose).toHaveBeenCalled();
  });

  it("still refuses a media type it cannot rasterize", async () => {
    const clip = makeClip({
      id: "vid-1",
      trackId: "video-1",
      name: "Take 1",
      mediaType: "video",
      sourceType: "imported",
      durationMs: 1000
    });

    await expect(
      renderRasterClipFrames(clip, [0], 320, 1920, 1080)
    ).rejects.toThrow(/Cannot rasterize video clip/);
  });
});
