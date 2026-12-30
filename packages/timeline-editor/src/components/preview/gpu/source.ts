import type { CompositeSource } from "./types.js";
import { previewVideoFrameReady } from "./videoFrameVersion.js";

/**
 * Whether a source is a canvas — an `OffscreenCanvas` a 3D render session draws
 * into, or a host surface passed through as one.
 *
 * Duck-typed rather than `instanceof OffscreenCanvas`, because the constructor
 * is absent in jsdom and in a worker-less environment, where the check would
 * throw or silently answer false for a real canvas.
 */
export function isCanvasSource(source: CompositeSource): boolean {
  return typeof (source as Partial<OffscreenCanvas>).getContext === "function";
}

/**
 * Whether a source is a WebCodecs `VideoFrame`. Guarded on the constructor,
 * which jsdom and older browsers do not have.
 */
export function isVideoFrameSource(source: CompositeSource): source is VideoFrame {
  return typeof VideoFrame !== "undefined" && source instanceof VideoFrame;
}

/**
 * Whether a composite source has decoded pixels ready to sample. Shared by the
 * WebGPU compositor (before uploading to a texture) and the Canvas2D fallback
 * (before `drawImage`).
 */
export function isSourceReady(source: CompositeSource): boolean {
  if (source instanceof HTMLVideoElement) {
    return source.readyState >= 2 && !source.seeking && previewVideoFrameReady(source) !== false;
  }
  if (source instanceof HTMLImageElement) {
    return source.complete && source.naturalWidth > 0;
  }
  // A closed frame reports a zero display size.
  if (isVideoFrameSource(source)) return source.displayWidth > 0;
  return source.width > 0;
}

/**
 * Whether to present the frame just composited. A scene that *has* layers but
 * drew none of them means every source is mid-decode — e.g. the incoming clip
 * at a cut is still seeking. Presenting then would flash opaque black (both
 * compositors seed the frame black), so we skip the present and the canvas
 * holds its last frame instead. An empty scene (no layers) still presents:
 * that's a genuine gap and should clear to black.
 */
export function shouldPresentFrame(
  layerCount: number,
  drawnCount: number
): boolean {
  return layerCount === 0 || drawnCount > 0;
}

/**
 * Whether to composite a frame at all. A decoded clip with no frame yet is
 * left out of the layer list, so a cut onto a clip whose decoder is still
 * opening looks like an empty scene, which {@link shouldPresentFrame} clears
 * to black. When nothing else draws, skip the frame and the canvas holds its
 * last picture, as it does for a `<video>` still seeking.
 */
export function shouldCompositeScene(
  layerCount: number,
  pendingDecodedCount: number
): boolean {
  return layerCount > 0 || pendingDecodedCount === 0;
}

/** Intrinsic pixel dimensions of a composite source. */
export function sourceDimensions(source: CompositeSource) {
  if (source instanceof HTMLVideoElement) {
    return {
      width: source.videoWidth || 0,
      height: source.videoHeight || 0
    };
  }
  if (source instanceof HTMLImageElement) {
    return {
      width: source.naturalWidth || 0,
      height: source.naturalHeight || 0
    };
  }
  if (isVideoFrameSource(source)) {
    return { width: source.displayWidth, height: source.displayHeight };
  }
  return { width: source.width, height: source.height };
}
