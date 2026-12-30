import type { MediaTrack, TimelineCamera2D, TimelineClip, TimelineTempo } from "@nodetool-ai/timeline";

import { Canvas2DCompositor } from "@nodetool-ai/timeline-editor/components/preview/gpu/canvas2dCompositor";
import {
  createAnimationCompileCache,
  resolveClipLayouts,
  resolveAnimatedLayerProps,
  resolveTextStaggerContext
} from "@nodetool-ai/timeline/render";
import { ShapeRasterizer } from "@nodetool-ai/timeline-editor/components/preview/shapeRender";
import { BitmapFrameScope } from "@nodetool-ai/timeline-editor/components/preview/BitmapFrameScope";
import { textMeasurer } from "@nodetool-ai/timeline-editor/components/preview/textMeasure";
import { TextRasterizer } from "@nodetool-ai/timeline-editor/components/preview/textRender";
import { ensureBundledFontsLoaded, ensureGoogleFontsLoaded } from "@nodetool-ai/timeline-editor/components/preview/fontLoading";
import {
  drawModel3DClipFrames,
  model3dSourceTimeSec
} from "@nodetool-ai/timeline-editor/components/Tracks/model3dClipFrames";

interface RasterClipFrame {
  width: number;
  height: number;
  dataUrl: string;
}

export async function renderRasterClipFrames(
  clip: TimelineClip,
  timelineTimes: number[],
  outputWidth: number,
  sequenceWidth: number,
  sequenceHeight: number,
  context?: { clips: TimelineClip[]; mediaTracks: MediaTrack[]; tempo?: TimelineTempo; camera2d?: TimelineCamera2D | null; fps?: number }
): Promise<RasterClipFrame[]> {
  if (
    clip.mediaType !== "text" &&
    clip.mediaType !== "shape" &&
    clip.mediaType !== "model3d"
  ) {
    throw new Error(`Cannot rasterize ${clip.mediaType} clip "${clip.name}".`);
  }

  const outputHeight = Math.max(
    1,
    Math.round((outputWidth * sequenceHeight) / sequenceWidth)
  );
  // These stills are handed to an agent as evidence, so they must show the
  // face the render will use rather than whatever loaded first.
  await ensureBundledFontsLoaded();
  await ensureGoogleFontsLoaded(
    context ? [clip, ...context.clips] : [clip]
  );

  const canvas = document.createElement("canvas");
  canvas.width = outputWidth;
  canvas.height = outputHeight;

  const compositor = new Canvas2DCompositor();
  const init = await compositor.init(canvas);
  if (!init.ok) {
    throw new Error(
      init.reason ?? "Could not initialize raster frame renderer."
    );
  }
  compositor.resize(outputWidth, outputHeight);
  compositor.setReferenceSize(sequenceWidth, sequenceHeight);

  const animationCache = createAnimationCompileCache();
  const animationCanvas = {
    width: sequenceWidth,
    height: sequenceHeight,
    fps: context?.fps ?? 30,
    measureText: textMeasurer()
  };
  const layoutTransform = context ? resolveClipLayouts(context.clips, animationCanvas).get(clip.id) : undefined;
  const animatedAt = (timelineTimeMs: number) => {
    const layer = {
      clip,
      transform: layoutTransform ?? clip.transform,
      opacity: clip.opacity ?? 1,
      camera2d: context?.camera2d
    };
    return context ? resolveAnimatedLayerProps(
      layer,
      timelineTimeMs,
      animationCanvas,
      animationCache,
      { clips: context.clips, mediaTracks: context.mediaTracks, tempo: context.tempo }
    ) : resolveAnimatedLayerProps(
      layer,
      timelineTimeMs,
      animationCanvas,
      animationCache
    );
  };

  // A 3D clip has no rasterizer: its pixels come from the same render session
  // the live preview draws with, one frame per requested time, composited
  // through the layer's own transform and effects like any other source.
  if (clip.mediaType === "model3d") {
    const animated = timelineTimes.map(animatedAt);
    try {
      return await drawModel3DClipFrames(
        clip,
        timelineTimes.map((timelineTimeMs, index) => ({
          timeSec: model3dSourceTimeSec(clip, timelineTimeMs),
          anim: animated[index]
        })),
        { width: outputWidth, height: outputHeight },
        (frame, index) => {
          compositor.setLayers([
            {
              id: clip.id,
              source: frame,
              opacity: animated[index].opacity,
              blendMode: clip.blendMode ?? "normal",
              zIndex: 0,
              transform: animated[index].transform,
              borderRadius: animated[index].borderRadius,
              shapeMask: animated[index].clipMask,
              effects: animated[index].effects
            }
          ]);
          compositor.render();
          return {
            width: outputWidth,
            height: outputHeight,
            dataUrl: canvas.toDataURL("image/jpeg", 0.8)
          };
        }
      );
    } finally {
      compositor.dispose();
    }
  }

  const textRasterizer = new TextRasterizer();
  const shapeRasterizer = new ShapeRasterizer();
  const sourceFrame = new BitmapFrameScope();
  const source =
    clip.mediaType === "text" && clip.textStyle
      ? textRasterizer.rasterize(clip.textStyle, sequenceWidth, sequenceHeight, undefined, sourceFrame)
      : clip.mediaType === "shape" && clip.shapeStyle
        ? shapeRasterizer.rasterize(
            clip.shapeStyle,
            sequenceWidth,
            sequenceHeight,
            sourceFrame
          )
        : null;

  if (!source) {
    compositor.dispose();
    textRasterizer.dispose();
    shapeRasterizer.dispose();
    sourceFrame.release();
    throw new Error(`Clip "${clip.name}" has no renderable style.`);
  }

  try {
    return timelineTimes.map((timelineTimeMs) => {
      const frameScope = new BitmapFrameScope();
      try {
      const animated = animatedAt(timelineTimeMs);
      // A staggered text clip re-rasterizes per requested time so the agent
      // sees the per-word motion mid-window, same draw path as preview/export.
      let frameSource = source;
      // A shape with a driven trim range redraws per requested time for the
      // same reason: its outline is different at every timecode.
      if (clip.mediaType === "shape" && animated.shapeStyle) {
        frameSource =
          shapeRasterizer.rasterize(
            animated.shapeStyle,
            sequenceWidth,
            sequenceHeight,
            frameScope
          ) ?? source;
      }
      if (clip.mediaType === "text" && animated.textStyle) {
        const stagger = resolveTextStaggerContext(
          clip,
          timelineTimeMs,
          animationCanvas,
          animationCache,
          context?.tempo
        );
        frameSource = textRasterizer.rasterize(animated.textStyle, sequenceWidth, sequenceHeight, stagger ?? undefined, frameScope) ?? source;
      }
      compositor.setLayers([
        {
          id: clip.id,
          source: frameSource,
          opacity: animated.opacity,
          blendMode: clip.blendMode ?? "normal",
          zIndex: 0,
          transform: animated.transform,
          borderRadius: animated.borderRadius,
          shapeMask: animated.clipMask,
          effects: animated.effects
        }
      ]);
      compositor.render();
      const result = {
        width: outputWidth,
        height: outputHeight,
        dataUrl: canvas.toDataURL("image/jpeg", 0.8)
      };
      return result;
      } finally {
        frameScope.release();
      }
    });
  } finally {
    compositor.dispose();
    textRasterizer.dispose();
    shapeRasterizer.dispose();
    sourceFrame.release();
  }
}
