/** @jsxImportSource @emotion/react */

import type { FrameSourceWindow } from "@nodetool-ai/timeline/render";

import React, {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from "react";
import { useTranslation } from "react-i18next";
import { css } from "@emotion/react";
import { useTheme } from "@mui/material/styles";
import type { Theme } from "@mui/material/styles";
import { useShallow } from "zustand/react/shallow";

import type { ClipEffect, ClipModel3DCamera, TimelineClip } from "@nodetool-ai/timeline";
import {
  clipSourceMsAt,
  model3dBakeLiveHash,
  hasTimeRemap,
  previewTake,
  renderableReframe,
  resolveReframeCrop,
  sampleReframeAt,
  sourceRate
} from "@nodetool-ai/timeline";
import { useTimelineStore } from "../../../stores/timeline/TimelineStore";
import { useTimelinePlaybackStore } from "../../../stores/timeline/TimelinePlaybackStore";
import { useTimelineUIStore } from "../../../stores/timeline/TimelineUIStore";
import { useSettingsStore } from "../../../stores/SettingsStore";
import { useTimelineHistoryBatch } from "../../../stores/timeline/useTimelineHistoryBatch";
import { useAssetStore } from "../../../stores/AssetStore";
import { useAssetRevisionStore } from "../../../stores/AssetRevisionStore";
import {
  getAssetPreviewUrl,
  isAssetPreviewProxyUrl,
  isVideoProxyPending
} from "../../../utils/assetHelpers";
import {
  FONT_SIZE_SANS,
  FONT_WEIGHT,
  BORDER_RADIUS,
  Z_INDEX,
  MagicGenerationFill,
  SPACING
} from "../../ui_primitives";

import { createCompositor } from "./gpu/createCompositor";
import {
  expectPreviewVideoFrame,
  markPreviewVideoSeeked,
  previewVideoFrameGeneration,
  previewVideoFrameReady,
  seekPreviewShutterFrame,
  trackPreviewVideoFrames
} from "./gpu/videoFrameVersion";
import type { CompositeLayer, CompositePrecomposite, TimelineCompositor } from "./gpu/types";
import { TransformGizmoOverlay } from "./TransformGizmoOverlay";
import { gizmoTransformPatch } from "../Inspector/keyframeRows";
import { ReframeFocusOverlay } from "./ReframeFocusOverlay";
import {
  clampVideoRate,
  decideVideoDrift,
  isClockAdvancing,
  SeekLatencyTracker,
  videoRateMode
} from "./playbackSync";
import { ClipTrackingOverlay } from "./ClipTrackingOverlay";
import { Model3DOrbitOverlay } from "./Model3DOrbitOverlay";
import {
  bakedClipSourceTimeSec,
  computeActiveLayers,
  computeActiveLayersWithHorizon,
  createAnimationCompileCache,
  effectiveAssetId,
  hasActiveAnimation,
  isClipActive,
  resolveAnimatedLayerProps,
  resolveTextStaggerContext,
  trackZ,
  PREVIEW_OVERLAY_Z,
  MAX_VIDEO_LAYERS,
  accumulateBlurSample,
  layerShutterTime,
  motionBlurSampleTimes,
  resolveFrameMotionBlur,
  resolveSceneMotionBlur,
  seedBlurAccumulation
} from "@nodetool-ai/timeline/scene";
import type {
  ActiveLayer,
  AnimatedLayerProps,
  RasterWindow
} from "@nodetool-ai/timeline/scene";
import {
  buildCompositeLayers,
  buildCompositeAdjustments,
  buildCompositePrecomposites,
  rasterWindowMargin,
  type ResolvedCompositeSource
} from "./compositeLayers";
import { matteOnlyLayers } from "./matteOverlay";
import {
  bindVideoSlots,
  bindPreparedVideoSlots,
  promotePreparedVideoSlot,
  videoSlotKey,
  type VideoSlotBinding
} from "./videoSlotPool";
import { Model3DLayerSource } from "./Model3DLayerSource";
import {
  alphaBakesToProbe,
  guardBakeHash,
  probeAlphaBake,
  type BakeUndecodable
} from "./bakeDecoding";
import { CaptionRasterizer } from "./captionRender";
import { TextRasterizer } from "./textRender";
import { ShapeRasterizer } from "./shapeRender";
import { BitmapFrameScope } from "./BitmapFrameScope";
import { previewBackingSize, previewQualityScale } from "./previewQuality";
import type { PreviewQuality } from "./previewQuality";
import { textMeasurer } from "./textMeasure";
import { PreviewRecovery } from "./PreviewRecovery";
import { watchVideoHealth } from "./videoHealth";
import { watchVideoProxy } from "./videoProxyWatch";
import {
  DecodedFrameSourcePool,
  type DecodedSourceRequest
} from "./decodedFrameSourcePool";
import { shouldCompositeScene } from "./gpu/source";
import { type PreviewFailureHandler } from "./previewFailure";
import { packageClipMediaUrl } from "../packageClipMedia";
import { useModel3DBakeAssetRevisions } from "../../../hooks/timeline/useModel3DAssetRevision";
import { hasTemporalDenoise, denoiseSourceTimes } from "@nodetool-ai/timeline/scene";
import { denoiseSourceClip, denoiseSlotId, isDenoiseSourceClip, previewClipSourceTimeSec } from "./denoiseSources";

interface PlaceholderLayer {
  clipId: string;
  trackIndex: number;
  status: TimelineClip["status"];
  name: string;
}

const HOT_POOL_SIZE = MAX_VIDEO_LAYERS;
const COLD_POOL_SIZE = 4;
const DECODE_POOL_SIZE = HOT_POOL_SIZE * 3;
const TOTAL_POOL_SIZE = DECODE_POOL_SIZE + COLD_POOL_SIZE;
/** Preload upcoming clips within this lookahead window (ms). */
const PRELOAD_LOOKAHEAD_MS = 30_000;
/**
 * Open a clip's WebCodecs decoder this long before it starts (D6). The pool
 * effect re-runs every `PRELOAD_TICK_MS` while playing, so the window adds one
 * tick to see each clip at least this early.
 */
const DECODER_LOOKAHEAD_MS = 2_000;
const PRELOAD_TICK_MS = 2_000;
/** LRU cap on cached decoded <img> elements. Keeps memory bounded in long
 *  sessions that touch many unique image assets. */
const IMAGE_CACHE_MAX = 64;
const UNCROPPED = { left: 0, right: 0, top: 0, bottom: 0 } as const;

/** Longest parent chain the animated-group check follows before giving up. */
const MAX_PARENT_HOPS = 64;
const clipIndexCache = new WeakMap<readonly TimelineClip[], Map<string, TimelineClip>>();

/**
 * Whether a layer sits inside a group that animates. A group's matrix and
 * opacity are folded into its children when the scene is resolved, not when
 * the layer's own animation is sampled, so a still child of a moving group
 * needs the scene re-resolved on every frame.
 */
function hasAnimatedAncestorGroup(
  layer: ActiveLayer,
  clips: readonly TimelineClip[]
): boolean {
  if (!layer.clip.parentId || clips.length === 0) return false;
  let byId = clipIndexCache.get(clips);
  if (!byId) {
    byId = new Map(clips.map((clip) => [clip.id, clip]));
    clipIndexCache.set(clips, byId);
  }
  let cursor = byId.get(layer.clip.parentId);
  // Bounded walk: the validator reports a parent cycle, the render ignores it.
  for (let hops = 0; cursor && hops < MAX_PARENT_HOPS; hops++) {
    if (
      cursor.animationLinks?.length ||
      cursor.animations?.some((animation) => animation.enabled !== false)
    ) {
      return true;
    }
    cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
  }
  return false;
}

/**
 * A live (unbaked) 3D layer's glTF animation clock is `sourceTimeSec`, which
 * the scene model sets. Whether the glTF has animations is known only once it
 * loads, so every live layer with an asset and a running clock counts.
 */
function isRunningModel3DLayer(layer: ActiveLayer): boolean {
  return (
    layer.kind === "model3d" &&
    layer.assetId !== undefined &&
    (layer.model3dStyle?.animation.speed ?? 0) !== 0
  );
}

function hasAnimatedGrain(effects: readonly ClipEffect[] | undefined): boolean {
  return effects?.some((effect) => effect.type === "grain" && effect.enabled && effect.animate) ?? false;
}

function hasClipFade(clip: TimelineClip): boolean {
  return (clip.fadeInMs ?? 0) > 0 || (clip.fadeOutMs ?? 0) > 0;
}

/** Scene properties that the shared model, rather than animation sampling, resolves. */
export function sceneRequiresPerFrameResolution(
  layers: readonly ActiveLayer[],
  animatedLayout = false,
  precomposites: readonly CompositePrecomposite[] = [],
  clips: readonly TimelineClip[] = []
): boolean {
  return animatedLayout ||
    precomposites.some((group) => group.transition !== undefined || hasAnimatedGrain(group.effects)) ||
    clips.some((clip) => clip.mediaType === "adjustment" && (hasClipFade(clip) || hasAnimatedGrain(clip.effects))) || layers.some(
    (layer) =>
      layer.transition !== undefined || layer.clip.reframe !== undefined ||
      // A clip fade is folded into the layer's opacity by the scene model, so
      // the layer set from the clip's first frame (opacity 0) cannot be reused.
      hasClipFade(layer.clip) ||
      (layer.matte !== undefined && hasClipFade(layer.matte.layer.clip)) ||
      layer.camera2d?.keyframes !== undefined ||
      isRunningModel3DLayer(layer) ||
      hasAnimatedAncestorGroup(layer, clips) ||
      (layer.matte !== undefined && hasAnimatedAncestorGroup(layer.matte.layer, clips))
  );
}

export function layoutDependsOnAnimatedText(clips: readonly TimelineClip[]): boolean {
  const animatedTextIds = new Set(
    clips
      .filter((clip) => clip.textStyle && clip.animations?.some((animation) => animation.enabled !== false))
      .map((clip) => clip.id)
  );
  if (animatedTextIds.size === 0) return false;
  const byId = new Map(clips.map((clip) => [clip.id, clip]));
  // Flex layout is a tree: an animated text clip's resolved position depends
  // on layout when ANY ancestor (its own parent, or that parent's parent, …)
  // is a flex container — that container's Yoga tree resolves this clip's
  // box, so a size change from its animation can move it and its siblings.
  const isInFlexTree = (clip: TimelineClip): boolean => {
    let cursor: TimelineClip | undefined = clip.parentId ? byId.get(clip.parentId) : undefined;
    while (cursor) {
      if (cursor.mediaType === "group" && cursor.layout?.display === "flex") return true;
      cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
    }
    return false;
  };
  return clips.some((clip) => animatedTextIds.has(clip.id) && isInFlexTree(clip));
}

const compositorStyles = (theme: Theme) =>
  css({
    position: "absolute",
    inset: 0,
    backgroundColor: theme.vars.palette.common.black,
    overflow: "hidden",
    display: "flex",
    alignItems: "center",
    justifyContent: "center"
  });

/**
 * Holds the preview canvas at the sequence's fixed aspect ratio. The
 * fit-rect is computed in JS each resize and applied as inline width /
 * height; the parent flexbox letterboxes / pillarboxes whichever axis
 * runs short.
 */
const frameStyles = css({
  position: "relative"
});

const canvasStyles = css({
  width: "100%",
  height: "100%",
  display: "block"
});

const overlayBadgeStyles = (theme: Theme, color: string) =>
  css({
    position: "absolute",
    top: theme.spacing(SPACING.xs),
    left: theme.spacing(SPACING.xs),
    zIndex: PREVIEW_OVERLAY_Z.badge,
    fontSize: FONT_SIZE_SANS.caption,
    lineHeight: 1,
    padding: theme.spacing(SPACING.xs, SPACING.lg),
    borderRadius: BORDER_RADIUS.xs,
    backgroundColor: color,
    color: theme.vars.palette.common.white,
    pointerEvents: "none",
    fontWeight: FONT_WEIGHT.semibold,
    letterSpacing: 0.5,
    textTransform: "uppercase"
  });

const placeholderLayerStyles = (theme: Theme) =>
  css({
    position: "absolute",
    inset: 0,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    flexDirection: "column",
    gap: theme.spacing(SPACING.xs),
    color: theme.vars.palette.text.disabled,
    fontSize: FONT_SIZE_SANS.label,
    userSelect: "none",
    pointerEvents: "none"
  });

// The shared "magic" wash + shimmer, reused from the sketch editor, washed
// over the whole preview frame while a generating clip is live at the
// playhead — so the preview animates in lockstep with its track clip. Sits
// below the corner status badges (PREVIEW_OVERLAY_Z.badge).
/**
 * A video layer the element pool has to hold open this frame. The pixels are
 * all the pool owns; everything else about the layer stays in the scene model,
 * where every host reads it.
 */
interface ActiveVideoSlot {
  clip: TimelineClip;
  clipId: string;
  assetUrl: string;
  /**
   * Set when the slot plays a `model3d` clip's Blender bake: the bake is the
   * clip's evaluated picture from its own first frame, so the element seeks by
   * clip-local time rather than by the clip's source mapping (§D6).
   */
  baked?: boolean;
  /** Set when `assetUrl` is the asset's preview proxy. */
  proxy?: boolean;
}

/**
 * Whether a slot wants the WebCodecs path. A proxy always does (D11), and
 * a bake never does (D12). Whether WebCodecs can decode the asset is the
 * pool's answer, not this one.
 */
function wantsDecodedVideo(
  slot: { baked?: boolean; proxy?: boolean },
  decoder: "element" | "webcodecs"
): boolean {
  if (slot.baked) return false;
  return slot.proxy === true || decoder === "webcodecs";
}

type AssetUrlEntry =
  | { status: "pending" }
  /** `proxy` marks the server's all-intra preview proxy (D11). */
  | { status: "resolved"; url: string; proxy: boolean }
  | { status: "failed" };

/** The assets an upcoming video clip decodes: its picture and a ready matte. */
function upcomingVideoAssetIds(clip: TimelineClip): Array<string | undefined> {
  const matte = clip.generatedMatte;
  return [
    effectiveAssetId(clip),
    matte && (matte.status ?? "ready") === "ready" ? matte.assetId : undefined
  ];
}

function isClipUpcoming(clip: TimelineClip, currentTimeMs: number): boolean {
  return (
    clip.startMs > currentTimeMs &&
    clip.startMs <= currentTimeMs + PRELOAD_LOOKAHEAD_MS
  );
}

interface PreviewSurfaceProps {
  readonly onFailure: PreviewFailureHandler;
  readonly onReady: () => void;
  readonly quality: PreviewQuality;
}

export const PreviewCompositor: React.FC<{ quality?: PreviewQuality }> = ({
  quality = "auto"
}) => {
  const pause = useTimelinePlaybackStore((s) => s.pause);
  const timelineId = useTimelineStore((s) => s.sequenceId);
  return (
    <PreviewRecovery
      key={timelineId}
      onPause={pause}
      timelineId={timelineId ?? undefined}
    >
      {(onFailure, onReady) => (
        <PreviewSurface onFailure={onFailure} onReady={onReady} quality={quality} />
      )}
    </PreviewRecovery>
  );
};

const PreviewSurface = memo((props: PreviewSurfaceProps) => {
  const { onFailure: reportFailure, onReady, quality } = props;
  const theme = useTheme();
  const { i18n, t } = useTranslation();
  const alive = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const onFailure: PreviewFailureHandler = useCallback(
    (failure) => {
      if (alive.current) reportFailure(failure);
    },
    [reportFailure]
  );

  // Reactive position — now updated only on discrete events (seek/scrub/
  // pause/stop), never per playback frame. Drives the scene at rest.
  const reactiveTimeMs = useTimelinePlaybackStore((s) => s.currentTimeMs);
  const isPlaying = useTimelinePlaybackStore((s) => s.isPlaying);
  /** The J/K/L shuttle rate; clip speed multiplies it. */
  const globalRate = useTimelinePlaybackStore((s) => s.rate);
  const getTimeMs = useTimelinePlaybackStore((s) => s.getTimeMs);

  // The time the React scene (active-layer set, placeholders, gizmo, badges)
  // is computed at. While paused it tracks the reactive position. While
  // playing it is advanced from the transient playhead by the rAF loop below,
  // but only when the *set of active clips* actually changes — so crossing a
  // clip boundary re-binds the pool, yet steady frames within a clip do NOT
  // re-render React.
  const [sceneTimeMs, setSceneTimeMs] = useState(reactiveTimeMs);
  const currentTimeMs = sceneTimeMs;

  const {
    tracks,
    clips,
    mediaTracks,
    camera2d,
    tempo,
    sequenceWidth,
    sequenceHeight,
    sequenceFps
  } = useTimelineStore(
    useShallow((s) => ({
      tracks: s.tracks,
      clips: s.clips,
      mediaTracks: s.mediaTracks,
      camera2d: s.camera2d,
      tempo: s.tempo,
      sequenceWidth: s.width,
      sequenceHeight: s.height,
      sequenceFps: s.fps
    }))
  );
  const qualityScale = previewQualityScale(
    quality,
    sequenceWidth,
    sequenceHeight,
    isPlaying
  );

  const patchClip = useTimelineStore((s) => s.patchClip);
  const addClipReframeKeyframe = useTimelineStore(
    (s) => s.addClipReframeKeyframe
  );
  const selectedClipId = useTimelineUIStore((s) =>
    s.selectedClipIds.size === 1 ? [...s.selectedClipIds][0] : null
  );
  const audition = useTimelineUIStore((s) => s.audition);
  // "Show matte": draw the selected clip's generated matte instead of the
  // frame it cuts, so the mask can be judged on its own.
  const matteViewEnabled = useTimelineUIStore((s) => s.matteViewEnabled);

  /**
   * Auditioning is a preview-only source substitution. Candidate outputs are
   * window-relative, so their source clock starts at zero while the clip's
   * timeline placement and duration remain unchanged.
   */
  const previewClips = useMemo(() => {
    if (!audition) return clips;
    const target = clips.find((clip) => clip.id === audition.clipId);
    const preview = target && previewTake(target, audition.takeId);
    if (!target || !preview) return clips;
    return clips.map((clip) => (clip.id === target.id ? preview : clip));
  }, [audition, clips]);

  // Collapses a whole gizmo drag (60-240 Hz `onChange`) into a single undo
  // entry instead of one per pointermove — see `onDragStart`/`onDragEnd` below.
  const gizmoHistory = useTimelineHistoryBatch();
  /** The clip as a gizmo gesture found it; keyframe edits measure from it. */
  const gizmoStartClipRef = useRef<TimelineClip | null>(null);

  const assetUrlCache = useRef<Map<string, AssetUrlEntry>>(new Map());
  const [urlCacheVersion, setUrlCacheVersion] = useState(0);
  /** Bumped when a bound video reports its dimensions, which the gizmo reads. */
  const [videoMetaVersion, setVideoMetaVersion] = useState(0);
  const getAsset = useAssetStore((s) => s.get);
  const bumpAssetRevision = useAssetRevisionStore((s) => s.bump);
  // Stops the proxy polls below when the preview unmounts.
  const proxyWatch = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    proxyWatch.current = controller;
    return () => {
      controller.abort();
      for (const [id, entry] of assetUrlCache.current) {
        if (entry.status === "pending") {
          assetUrlCache.current.delete(id);
        }
      }
    };
  }, []);

  // A relink keeps the asset id but moves its media URL to the new file's
  // version, and a finished preview proxy replaces it. Drop the resolved
  // entry so the next frame resolves it again.
  const assetRevisions = useAssetRevisionStore((s) => s.revisions);
  const seenRevisions = useRef(assetRevisions);
  useEffect(() => {
    const previous = seenRevisions.current;
    seenRevisions.current = assetRevisions;
    let changed = false;
    for (const [assetId, revision] of Object.entries(assetRevisions)) {
      if (
        previous[assetId] !== revision &&
        assetUrlCache.current.delete(assetId)
      ) {
        changed = true;
      }
    }
    if (changed) {
      setUrlCacheVersion((v) => v + 1);
    }
  }, [assetRevisions]);

  const resolveUrl = useCallback(
    (assetId: string | undefined): string | undefined => {
      if (!assetId) {
        return undefined;
      }
      const packageUrl = packageClipMediaUrl(assetId);
      if (packageUrl) {
        return packageUrl;
      }
      const cached = assetUrlCache.current.get(assetId);
      return cached?.status === "resolved" ? cached.url : undefined;
    },
    []
  );
  const isProxyAsset = useCallback((assetId: string | undefined): boolean => {
    if (!assetId) return false;
    const cached = assetUrlCache.current.get(assetId);
    return cached?.status === "resolved" && cached.proxy;
  }, []);

  const loadAsset = useCallback(
    (assetId: string | undefined): void => {
      const signal = proxyWatch.current?.signal;
      if (
        !assetId ||
        packageClipMediaUrl(assetId) ||
        !signal ||
        signal.aborted ||
        assetUrlCache.current.has(assetId)
      ) {
        return;
      }
      assetUrlCache.current.set(assetId, { status: "pending" });
      void getAsset(assetId)
        .then((asset) => {
          if (signal.aborted || !alive.current) {
            return;
          }
          const url = getAssetPreviewUrl(asset);
          if (isVideoProxyPending(asset)) {
            watchVideoProxy(assetId, {
              fetchAsset: getAsset,
              onReady: bumpAssetRevision,
              signal
            });
          }
          if (url) {
            assetUrlCache.current.set(assetId, {
              status: "resolved",
              url,
              proxy: isAssetPreviewProxyUrl(asset, url)
            });
            setUrlCacheVersion((version) => version + 1);
          } else {
            assetUrlCache.current.set(assetId, { status: "failed" });
            onFailure({
              stage: "asset",
              resourceId: assetId,
              error: new Error("Asset has no media URL")
            });
          }
        })
        .catch((error: unknown) => {
          if (signal.aborted || !alive.current) {
            return;
          }
          assetUrlCache.current.set(assetId, { status: "failed" });
          onFailure({ stage: "asset", resourceId: assetId, error });
        });
    },
    [getAsset, bumpAssetRevision, onFailure]
  );

  /**
   * The 3D layers' pixels: one three.js render session per active `model3d`
   * clip, capped and evicted by the pool itself. A session resolves
   * asynchronously, so `model3dVersion` bumps when one becomes ready (or turns
   * out to be impossible on this machine) and re-runs the scene memo below.
   */
  const [model3dVersion, setModel3dVersion] = useState(0);
  const model3dSource = useMemo(
    () =>
      new Model3DLayerSource({
        resolveUrl,
        onChange: () => setModel3dVersion((v) => v + 1)
      }),
    [resolveUrl]
  );
  useEffect(() => {
    model3dSource.revive();
    return () => model3dSource.dispose();
  }, [model3dSource]);
  // A set saved from the model editor keeps its asset id, so the pool has to
  // be told to load the model again.
  const seenModel3dRevisions = useRef(assetRevisions);
  useEffect(() => {
    const previous = seenModel3dRevisions.current;
    seenModel3dRevisions.current = assetRevisions;
    let changed = false;
    for (const [assetId, revision] of Object.entries(assetRevisions)) {
      if (previous[assetId] !== revision) {
        model3dSource.invalidateAsset(assetId);
        changed = true;
      }
    }
    if (changed) {
      setModel3dVersion((v) => v + 1);
    }
  }, [assetRevisions, model3dSource]);

  /**
   * The pose an orbit gesture is mid-way through, before it is written to the
   * document. The overlay commits once per gesture, so without this the
   * picture would not move until the pointer came up.
   */
  const [orbitPose, setOrbitPose] = useState<{
    clipId: string;
    camera: ClipModel3DCamera;
  } | null>(null);

  // Hidden HTMLVideoElement pool — still browser-decoded, but never rendered.
  // Their pixels are uploaded each frame to GPU textures by the compositor.
  const videoRefs = useRef<HTMLVideoElement[]>([]);
  const videoFrameCleanups = useRef<Map<HTMLVideoElement, () => void>>(new Map());
  const renderFrameRef = useRef<() => void>(() => {});
  const isPlayingRef = useRef(isPlaying);
  isPlayingRef.current = isPlaying;
  /** True while the master clock is advancing. Elements stay paused until it
   *  is, so the picture does not run ahead of audio still decoding on Play.
   *  Reset before the pool effect each time `isPlaying` changes. */
  const clockAdvancingRef = useRef(false);
  const globalRateRef = useRef(globalRate);
  globalRateRef.current = globalRate;
  useEffect(() => {
    clockAdvancingRef.current = false;
  }, [isPlaying]);
  /** Stable `clipId:assetUrl` → hot-slot binding (`videoSlotPool`). Survives
   *  neighbor-clip churn during transition overlaps so an active clip keeps
   *  its HTMLVideoElement (no reload + seek glitch when the previous clip
   *  ends), and gives a matted clip's picture and its mask a slot each. */
  const clipSlotMap = useRef<Map<string, VideoSlotBinding>>(new Map());
  const preparedSlotMap = useRef<Map<string, number>>(new Map());

  // WebCodecs decoders for the clips that do not use the element pool (D11).
  // Created in the effect, not in a memo, so a StrictMode remount gets a live
  // pool instead of the one its first cleanup disposed.
  const previewDecoder = useSettingsStore(
    (s) => s.settings.timelinePreviewDecoder
  );
  const decodedPoolRef = useRef<DecodedFrameSourcePool | null>(null);
  /** Decoded layers the last `buildLayers` left out for want of a frame. */
  const pendingDecodedLayersRef = useRef(0);
  /** Bumped when a decoder opens, falls back, or closes. */
  const [decoderVersion, setDecoderVersion] = useState(0);
  const onFailureRef = useRef(onFailure);
  onFailureRef.current = onFailure;
  useEffect(() => {
    const pool = new DecodedFrameSourcePool({
      maxOpen: TOTAL_POOL_SIZE,
      onChange: () => setDecoderVersion((v) => v + 1),
      onFailure: (key, error) =>
        onFailureRef.current({ stage: "video-decode", resourceId: key, error })
    });
    decodedPoolRef.current = pool;
    setDecoderVersion((v) => v + 1);
    return () => {
      pool.dispose();
      if (decodedPoolRef.current === pool) decodedPoolRef.current = null;
    };
  }, []);
  const [poolReady, setPoolReady] = useState(false);
  const poolContainerRef = useRef<HTMLDivElement>(null);

  // Image element cache, keyed by URL — fed to the compositor as image layers.
  // Capped LRU (insertion order = recency) to bound memory in long sessions.
  const imageElementCache = useRef<Map<string, HTMLImageElement>>(new Map());
  useEffect(() => {
    const cache = imageElementCache.current;
    return () => {
      for (const image of cache.values()) {
        image.onload = null;
        image.onerror = null;
      }
      cache.clear();
    };
  }, []);

  const metadataSeekCleanups = useRef<Map<HTMLVideoElement, () => void>>(new Map());
  const seekReadyCleanups = useRef<Map<HTMLVideoElement, () => void>>(new Map());
  const pendingVideoPlays = useRef<Map<HTMLVideoElement, () => void>>(new Map());

  const containerRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const blurCanvasRef = useRef<HTMLCanvasElement>(null);
  const compositorRef = useRef<TimelineCompositor | null>(null);
  // Text and shapes rasterize only where they draw, placed through
  // `sourceWindow`. The WebGPU compositor reads windows; Canvas 2D does not.
  const windowedRastersRef = useRef(false);
  const captionRasterizerRef = useRef<CaptionRasterizer>(
    new CaptionRasterizer()
  );
  const textRasterizerRef = useRef<TextRasterizer>(new TextRasterizer());
  const shapeRasterizerRef = useRef<ShapeRasterizer>(new ShapeRasterizer());
  const pendingBitmapFramesRef = useRef<BitmapFrameScope[]>([]);
  const publishBitmapCacheMetrics = (peakFrame = false): void => {
    const canvas = canvasRef.current;
    const perfWindow = window as Window & {
      __nodetoolTimelinePerf?: (event: unknown) => void;
      __timelineBitmapCache?: {
        textBytes: number;
        shapeBytes: number;
        peakTextBytes: number;
        peakShapeBytes: number;
      };
    };
    if (!canvas || !perfWindow.__nodetoolTimelinePerf) return;
    const textBytes = textRasterizerRef.current.residentBytes;
    const shapeBytes = shapeRasterizerRef.current.residentBytes;
    canvas.dataset.textBitmapCacheBytes = String(textBytes);
    canvas.dataset.shapeBitmapCacheBytes = String(shapeBytes);
    if (peakFrame) {
      canvas.dataset.textBitmapCachePeakBytes = String(Math.max(
        Number(canvas.dataset.textBitmapCachePeakBytes ?? 0),
        textBytes
      ));
      canvas.dataset.shapeBitmapCachePeakBytes = String(Math.max(
        Number(canvas.dataset.shapeBitmapCachePeakBytes ?? 0),
        shapeBytes
      ));
    }
    perfWindow.__timelineBitmapCache = {
      textBytes,
      shapeBytes,
      peakTextBytes: Number(canvas.dataset.textBitmapCachePeakBytes ?? textBytes),
      peakShapeBytes: Number(canvas.dataset.shapeBitmapCachePeakBytes ?? shapeBytes)
    };
  };
  const releaseBitmapFrames = (): void => {
    for (const frame of pendingBitmapFramesRef.current.splice(0)) frame.release();
    publishBitmapCacheMetrics();
  };
  const [gpuReady, setGpuReady] = useState(false);
  const previewBlur = useMemo(() => resolveSceneMotionBlur(previewClips, undefined), [previewClips]);
  const [gpuFailed, setGpuFailed] = useState(false);

  // Frame element CSS size, mirrored into state so the transform gizmo
  // overlay can map clip space → screen pixels.
  const [frameSize, setFrameSize] = useState({ w: 0, h: 0 });

  useLayoutEffect(() => {
    const container = poolContainerRef.current;
    if (!container) {
      return;
    }
    const pool: HTMLVideoElement[] = [];
    const cleanups: Array<() => void> = [];
    for (let i = 0; i < TOTAL_POOL_SIZE; i++) {
      const el = document.createElement("video");
      el.preload = "auto";
      el.playsInline = true;
      el.muted = true; // muted for autoplay policy; audio is via AudioGraph
      el.crossOrigin = "anonymous";
      // Off-screen pixel sink: present in DOM so the browser keeps decoding,
      // but invisible (1x1, opacity 0). Kept inside the offscreen container.
      el.style.cssText =
        "position:absolute;width:1px;height:1px;opacity:0;pointer-events:none;";
      pool.push(el);
      cleanups.push(watchVideoHealth(el, onFailure));
      container.appendChild(el);
    }
    videoRefs.current = pool;
    setPoolReady(true);

    return () => {
      cleanups.forEach((cleanup) => cleanup());
      for (const el of pool) {
        metadataSeekCleanups.current.get(el)?.();
        seekReadyCleanups.current.get(el)?.();
        pendingVideoPlays.current.delete(el);
        videoFrameCleanups.current.get(el)?.();
        el.pause();
        // Plain `el.src = ""` resolves to the document URL and can fire a
        // spurious request; this is what actually clears the media element.
        el.removeAttribute("src");
        el.load();
        if (container.contains(el)) {
          container.removeChild(el);
        }
      }
      videoRefs.current = [];
      videoFrameCleanups.current.clear();
      metadataSeekCleanups.current.clear();
      seekReadyCleanups.current.clear();
      pendingVideoPlays.current.clear();
      preparedSlotMap.current.clear();
      clipSlotMap.current.clear();
      setPoolReady(false);
    };
  }, [onFailure]);

  useEffect(() => {
    let cancelled = false;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onContextLost = (event: Event): void => {
      event.preventDefault();
      onFailure({
        stage: "renderer-context-lost",
        error: new Error("Preview canvas context was lost")
      });
    };
    canvas.addEventListener("contextlost", onContextLost);

    createCompositor(canvas, onFailure)
      .then(({ compositor, backend, init }) => {
        if (cancelled) {
          compositor.dispose();
          return;
        }
        if (init.ok) {
          compositorRef.current = compositor;
          windowedRastersRef.current = backend === "webgpu";
          setGpuReady(true);
        } else {
          setGpuFailed(true);
          onFailure({
            stage: "renderer-init",
            error: new Error(
              init.reason ?? "Preview renderer could not initialize"
            )
          });
          compositor.dispose();
        }
      })
      .catch((error) => {
        if (!cancelled) {
          setGpuFailed(true);
          onFailure({ stage: "renderer-init", error });
        }
      });

    const rasterizer = captionRasterizerRef.current;
    const textRasterizer = textRasterizerRef.current;
    const shapeRasterizer = shapeRasterizerRef.current;
    return () => {
      cancelled = true;
      canvas.removeEventListener("contextlost", onContextLost);
      releaseBitmapFrames();
      compositorRef.current?.dispose();
      compositorRef.current = null;
      rasterizer.dispose();
      textRasterizer.dispose();
      shapeRasterizer.dispose();
      setGpuReady(false);
    };
  }, [onFailure]);

  // Compute a fit-rect that preserves the sequence aspect inside the
  // outer container. Drives both the frame element's CSS pixel dimensions
  // (so the canvas + overlays sit on a fixed-aspect surface) and the
  // canvas backing buffer (devicePixelRatio aware).
  useLayoutEffect(() => {
    const container = containerRef.current;
    const frame = frameRef.current;
    const canvas = canvasRef.current;
    if (!container || !frame || !canvas) return;
    const apply = () => {
      try {
        const rect = container.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) return;
        const aspect =
          sequenceWidth > 0 && sequenceHeight > 0
            ? sequenceWidth / sequenceHeight
            : 16 / 9;
        const fitByWidth = { w: rect.width, h: rect.width / aspect };
        const fit =
          fitByWidth.h <= rect.height
            ? fitByWidth
            : { w: rect.height * aspect, h: rect.height };
        frame.style.width = `${fit.w}px`;
        frame.style.height = `${fit.h}px`;
        setFrameSize((prev) =>
          prev.w === fit.w && prev.h === fit.h ? prev : { w: fit.w, h: fit.h }
        );

        const backingSize = previewBackingSize(
          fit.w,
          fit.h,
          window.devicePixelRatio || 1,
          qualityScale,
          sequenceWidth,
          sequenceHeight
        );
        const { width: w, height: h } = backingSize;
        const blurCanvas = blurCanvasRef.current;
        if (blurCanvas && (blurCanvas.width !== w || blurCanvas.height !== h)) {
          blurCanvas.width = w;
          blurCanvas.height = h;
        }
        if (canvas.width !== w || canvas.height !== h) {
          canvas.width = w;
          canvas.height = h;
          compositorRef.current?.resize(w, h);
          compositorRef.current?.setLayers(
            buildLayersRef.current(currentTimeMsRef.current),
            framePrecompositesRef.current,
            buildAdjustmentsRef.current(currentTimeMsRef.current)
          );
          compositorRef.current?.render();
          releaseBitmapFrames();
        }
      } catch (error) {
        onFailure({ stage: "renderer-resize", error });
      } finally {
        releaseBitmapFrames();
      }
    };
    apply();
    const ro = new ResizeObserver(apply);
    ro.observe(container);
    // Moving the window to another display, or browser zoom, changes only
    // devicePixelRatio: the container keeps its size, so the observer stays
    // silent. A resolution query fires once per change and must be re-armed
    // for the new ratio.
    let dprQuery: MediaQueryList | null = null;
    const onDprChange = () => {
      apply();
      watchDpr();
    };
    const watchDpr = () => {
      dprQuery?.removeEventListener("change", onDprChange);
      dprQuery =
        typeof window.matchMedia === "function"
          ? window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`)
          : null;
      dprQuery?.addEventListener("change", onDprChange);
    };
    watchDpr();
    return () => {
      ro.disconnect();
      dprQuery?.removeEventListener("change", onDprChange);
    };
  }, [sequenceWidth, sequenceHeight, qualityScale, onFailure]);

  // transform.position is stored in sequence pixels; tell the compositor the
  // sequence resolution so placement doesn't depend on viewport size / DPR.
  useEffect(() => {
    if (!gpuReady) return;
    try {
      compositorRef.current?.setReferenceSize(sequenceWidth, sequenceHeight);
    } catch (error) {
      onFailure({ stage: "renderer-reference-size", error });
    }
  }, [gpuReady, sequenceWidth, sequenceHeight, onFailure]);

  // While paused (and on every discrete seek/scrub/stop) follow the reactive
  // position exactly so scrubbing repaints the right frame.
  useEffect(() => {
    if (isPlaying) return;
    setSceneTimeMs(reactiveTimeMs);
  }, [reactiveTimeMs, isPlaying]);

  const clipById = useMemo(
    () => new Map(previewClips.map((c) => [c.id, c])),
    [previewClips]
  );
  const animatedLayout = useMemo(
    () => layoutDependsOnAnimatedText(previewClips),
    [previewClips]
  );

  // Memoized preset→curve compilation for motion-design animations, so the
  // rAF loop only samples (never compiles). Invalidated internally when a
  // clip's animations / duration / canvas size change.
  const animCacheRef = useRef(createAnimationCompileCache());
  // The space a group transform and an animation offset are authored in: the
  // sequence's own resolution, never the viewport's.
  const sceneCanvas = useMemo(
    () => ({
      width: sequenceWidth,
      height: sequenceHeight,
      fps: sequenceFps,
      measureText: textMeasurer()
    }),
    [sequenceWidth, sequenceHeight, sequenceFps]
  );
  /**
   * A `model3d` clip whose Blender bake still matches the live document plays
   * that bake as a video layer; on any mismatch the live 3D layer draws (§D6).
   * Without this resolver the scene model has nothing to compare against and
   * every 3D clip stays live.
   */
  const bakeAssetRevisions = useModel3DBakeAssetRevisions(previewClips);
  const liveBakeHash = useCallback(
    (clip: TimelineClip): string =>
      model3dBakeLiveHash(
        clip,
        { fps: sequenceFps, width: sequenceWidth, height: sequenceHeight },
        clip.currentAssetId
          ? bakeAssetRevisions.get(clip.currentAssetId)
          : undefined
      ),
    [sequenceFps, sequenceWidth, sequenceHeight, bakeAssetRevisions]
  );

  /**
   * Alpha bakes this browser turned out not to play — VP9 with alpha decodes
   * in Chromium and Firefox and not in Safari (§R6). Each is probed once and
   * then treated as no bake at all, so the live 3D layer draws rather than an
   * opaque box over the footage.
   */
  const [undecodableBakes, setUndecodableBakes] = useState<BakeUndecodable[]>(
    []
  );
  const probedBakes = useRef<Set<string>>(new Set());
  useEffect(() => {
    let cancelled = false;
    for (const bake of alphaBakesToProbe(clips, liveBakeHash)) {
      if (probedBakes.current.has(bake.assetId)) continue;
      loadAsset(bake.assetId);
      const url = resolveUrl(bake.assetId);
      if (!url) continue;
      probedBakes.current.add(bake.assetId);
      void probeAlphaBake(url).then((reason) => {
        if (!reason || cancelled) return;
        setUndecodableBakes((prev) =>
          prev.some((b) => b.assetId === bake.assetId)
            ? prev
            : [...prev, { ...bake, reason }]
        );
      });
    }
    return () => {
      cancelled = true;
    };
  }, [clips, liveBakeHash, loadAsset, resolveUrl, urlCacheVersion]);

  const model3dBakeHash = useMemo(
    () => guardBakeHash(liveBakeHash, undecodableBakes),
    [liveBakeHash, undecodableBakes]
  );
  // Latest sequence resolution, read by the rAF loop (whose closure only
  // rebinds on [gpuReady, isPlaying]) to resolve animation offsets in px.
  const canvasSizeRef = useRef({
    width: sequenceWidth,
    height: sequenceHeight
  });
  canvasSizeRef.current = { width: sequenceWidth, height: sequenceHeight };
  // Active layers from the last scene computation, valid until the next
  // clip/word boundary — used per tick to test for in-flight animation.
  const lastLayersRef = useRef<ActiveLayer[]>([]);
  // Latest React scene time, read by the paused one-shot render path.
  const currentTimeMsRef = useRef(currentTimeMs);
  currentTimeMsRef.current = currentTimeMs;

  // Signature of the visible scene at a given time: the ordered active layer
  // ids plus, for captions, which word is currently spoken (so a highlight
  // change inside one clip still bumps the scene during playback). Used to
  // decide when the rAF loop must re-render React / re-composite. Also
  // returns the change horizon so the loop can skip recomputing this while
  // the query time stays inside the current clip/word boundaries.
  const sceneSignature = useCallback(
    (timeMs: number) => {
      const { layers, precomposites, adjustments, nextChangeMs } = computeActiveLayersWithHorizon(
        tracks,
        previewClips,
        timeMs,
        {
          maxVideoLayers: HOT_POOL_SIZE,
          canvas: sceneCanvas,
          animationCache: animCacheRef.current,
          model3dBakeHash,
          mediaTracks,
          camera2d,
          tempo
        }
      );
      let sig = "";
      for (const l of layers) {
        sig += `${l.kind}:${l.clipId}`;
        if (l.kind === "video" || l.kind === "image") {
          sig += `@${l.assetId ?? ""}`;
        }
        if (l.kind === "caption" && l.caption) {
          sig += `#${l.caption.words.findIndex((w) => w.active)}`;
        }
        if (l.transition) sig += `~${l.transition.role}`;
        sig += "|";
      }
      for (const group of precomposites) {
        sig += `group:${group.clipId}:${group.transition?.role ?? ""}|`;
      }
      for (const adjustment of adjustments) sig += `adjustment:${adjustment.clipId}|`;
      return { signature: sig, nextChangeMs, layers };
    },
    [tracks, previewClips, mediaTracks, camera2d, tempo, sceneCanvas, model3dBakeHash]
  );

  const { sceneLayers, sourceLayers, precomposites, adjustments, activeVideoSlots, placeholderLayers } =
    useMemo(() => {
      // The same scene description the offline exporter and the server render
      // consume, kept whole: what a layer draws with — its group's matrix and
      // precomposite, its cut, its shape mask, its track matte — is resolved
      // here once and read by `buildLayers` below.
      const { layers: composite, precomposites: groups, adjustments: treatments } =
        computeActiveLayersWithHorizon(tracks, previewClips, currentTimeMs, {
          maxVideoLayers: HOT_POOL_SIZE,
          canvas: sceneCanvas,
          animationCache: animCacheRef.current,
          model3dBakeHash,
          mediaTracks,
          camera2d,
          tempo
        });
      const layers = matteViewEnabled
        ? matteOnlyLayers(composite, selectedClipId)
        : composite;

      const sourceLayers = [...layers];
      const videoSlots: ActiveVideoSlot[] = [];
      const placeholders: PlaceholderLayer[] = [];
      const placeholderClipIds = new Set<string>();
      const addPlaceholder = (layer: ActiveLayer): void => {
        if (placeholderClipIds.has(layer.clipId)) return;
        placeholderClipIds.add(layer.clipId);
        placeholders.push({
          clipId: layer.clipId,
          trackIndex: layer.trackIndex,
          status: layer.clip.status,
          name: layer.clip.name
        });
      };
      // A matte source is held out of `layers` so it never draws itself, but
      // its pixels still have to be decoded — including into a pool slot when
      // it is a video.
      const visit = (layer: ActiveLayer): void => {
        if (layer.matte) visit(layer.matte.layer);
        if (
          layer.kind === "caption" ||
          layer.kind === "text" ||
          layer.kind === "shape"
        ) {
          return;
        }
        const url = resolveUrl(layer.assetId);
        if (!url) {
          addPlaceholder(layer);
          return;
        }
        if (layer.kind === "video") {
          const slot: ActiveVideoSlot = {
            clip: layer.clip,
            clipId: layer.clipId,
            assetUrl: url
          };
          if (layer.bakeSourceTimeSec !== undefined) slot.baked = true;
          if (isProxyAsset(layer.assetId)) slot.proxy = true;
          videoSlots.push(slot);
          return;
        }
        if (
          layer.kind === "model3d" &&
          model3dSource.state(layer.clipId)?.status === "unavailable"
        ) {
          // No WebGL, or a model that could not be loaded (R1). Draw the
          // outlined placeholder rather than a silent gap in the frame.
          addPlaceholder(layer);
        }
      };
      for (const layer of layers) visit(layer);

      if (previewBlur.samplesPerFrame > 1) {
        const frameMs = 1000 / Math.max(1, sequenceFps);
        const frameBlur = resolveFrameMotionBlur(previewClips, undefined, currentTimeMs, frameMs, tracks);
        const sampleTimes = motionBlurSampleTimes(currentTimeMs, frameMs, frameBlur);
        const bound = new Set(videoSlots.map((slot) => videoSlotKey(slot.clipId, slot.assetUrl)));
        const bindShutterVideo = (layer: ActiveLayer): void => {
          if (layer.matte) bindShutterVideo(layer.matte.layer);
          if (layer.kind !== "video" || !layer.assetId) return;
          const url = resolveUrl(layer.assetId);
          if (!url) return;
          const key = videoSlotKey(layer.clipId, url);
          if (bound.has(key)) return;
          bound.add(key);
          videoSlots.push({ clip: layer.clip, clipId: layer.clipId, assetUrl: url });
        };
        for (const sampleMs of [sampleTimes[0], sampleTimes[sampleTimes.length - 1]]) {
          const shutterLayers = computeActiveLayers(tracks, previewClips, sampleMs, {
            maxVideoLayers: HOT_POOL_SIZE,
            canvas: sceneCanvas,
            animationCache: animCacheRef.current,
            model3dBakeHash,
            mediaTracks,
            camera2d,
            tempo
          });
          sourceLayers.push(...shutterLayers);
          shutterLayers.forEach(bindShutterVideo);
        }
      }

      for (const slot of [...videoSlots]) {
        if (slot.baked || slot.clip.mediaType !== "video") continue;
        const layer = sourceLayers.find(candidate => candidate.clipId === slot.clipId);
        const effects = layer ? resolveAnimatedLayerProps(layer, currentTimeMs, sceneCanvas, animCacheRef.current,
          {mediaTracks, clips: previewClips, tempo}).effects ?? layer.effects : slot.clip.effects;
        if (!hasTemporalDenoise(effects)) continue;
        for (const role of ["before", "after"] as const) {
          const clip = denoiseSourceClip(slot.clip, role);
          videoSlots.push({...slot, clip, clipId: denoiseSlotId(slot.clipId, role)});
        }
      }
      return {
        sceneLayers: layers,
        sourceLayers,
        precomposites: buildCompositePrecomposites(groups),
        adjustments: buildCompositeAdjustments(treatments),
        activeVideoSlots: videoSlots,
        placeholderLayers: placeholders
      };
    }, [
      tracks,
      previewClips,
      mediaTracks,
      camera2d,
      tempo,
      currentTimeMs,
      sequenceFps,
      previewBlur,
      resolveUrl,
      isProxyAsset,
      urlCacheVersion,
      sceneCanvas,
      model3dSource,
      model3dVersion,
      matteViewEnabled,
      selectedClipId
    ]);

  // Each active video decodes on one path for its whole life (D2). A slot
  // wants WebCodecs by setting or because it plays a proxy; it moves to the
  // element pool only when the pool reports that WebCodecs cannot open it.
  const { elementVideoSlots, decodedVideoSlots } = useMemo(() => {
    const pool = decodedPoolRef.current;
    const element: ActiveVideoSlot[] = [];
    const decoded: ActiveVideoSlot[] = [];
    for (const slot of activeVideoSlots) {
      const useDecoder =
        wantsDecodedVideo(slot, previewDecoder) && !pool?.isFallback(slot.assetUrl);
      (useDecoder ? decoded : element).push(slot);
    }
    return { elementVideoSlots: element, decodedVideoSlots: decoded };
    // `decoderVersion` re-reads the pool's fallback set.
  }, [activeVideoSlots, previewDecoder, decoderVersion]);
  const decodedSlotKeys = useMemo(
    () => new Set(decodedVideoSlots.map((slot) => videoSlotKey(slot.clipId, slot.assetUrl))),
    [decodedVideoSlots]
  );
  const decodedVideoSlotsRef = useRef(decodedVideoSlots);
  decodedVideoSlotsRef.current = decodedVideoSlots;

  // Source selection belongs to the scene model, including shutter samples and mattes.
  useEffect(() => {
    const visit = (layer: ActiveLayer): void => {
      if (layer.matte) {
        visit(layer.matte.layer);
      }
      loadAsset(layer.assetId);
    };
    sourceLayers.forEach(visit);
  }, [sourceLayers, assetRevisions, loadAsset]);

  // Hold a render session only while its clip is on screen: each one is a
  // WebGL context, and a browser has about sixteen (R2).
  useEffect(() => {
    model3dSource.retain(
      sceneLayers.filter((l) => l.kind === "model3d").map((l) => l.clipId)
    );
  }, [model3dSource, sceneLayers]);

  // Source dims + transform for the single selected clip, but only while it is
  // actually rendered (active at the playhead) so the gizmo traces a visible
  // box. Dimensions come from the already-decoded media elements.
  const selectedGizmo = useMemo(() => {
    if (!selectedClipId) return null;
    const clip = clipById.get(selectedClipId);
    if (!clip) return null;

    let w = 0;
    let h = 0;
    // The gizmo traces the picture, so it reads the picture layer's slot — a
    // matted clip also owns the slot holding its mask, and that one is the
    // same size only by coincidence.
    const videoLayer = sceneLayers.find(
      (l) => l.clipId === selectedClipId && l.kind === "video"
    );
    const videoUrl = videoLayer ? resolveUrl(videoLayer.assetId) : undefined;
    const imageLayer = sceneLayers.find(
      (l) => l.clipId === selectedClipId && l.kind === "image"
    );
    const imageUrl = imageLayer ? resolveUrl(imageLayer.assetId) : undefined;
    if (videoUrl) {
      const key = videoSlotKey(selectedClipId, videoUrl);
      const decoded = decodedSlotKeys.has(key)
        ? decodedPoolRef.current?.state(key, videoUrl)
        : undefined;
      if (decoded?.status === "ready") {
        w = decoded.source.width;
        h = decoded.source.height;
      } else {
        const binding = clipSlotMap.current.get(key);
        const el = binding ? videoRefs.current[binding.index] : undefined;
        w = el?.videoWidth ?? 0;
        h = el?.videoHeight ?? 0;
      }
    } else if (imageUrl) {
      const img = imageElementCache.current.get(imageUrl);
      w = img?.naturalWidth ?? 0;
      h = img?.naturalHeight ?? 0;
    } else {
      return null;
    }
    if (w <= 0 || h <= 0) return null;
    // The box traces what is drawn: the picture layer's transform carries the
    // animation and group, and its crop shrinks the quad. Edits still go to
    // the stored `clip.transform`.
    // The scene's layer holds the transform before animation, so the box is
    // sampled at the playhead the way the frame is.
    const drawn = videoLayer ?? imageLayer;
    const displayTransform = drawn
      ? resolveAnimatedLayerProps(drawn, currentTimeMs, sceneCanvas, animCacheRef.current, {
          mediaTracks,
          clips: previewClips,
          tempo
        }).transform
      : undefined;
    return {
      clipId: selectedClipId,
      transform: clip.transform,
      displayTransform,
      parentMatrix: drawn?.parentMatrix,
      crop: drawn?.crop,
      sourceWidth: w,
      sourceHeight: h
    };
  }, [
    selectedClipId,
    clipById,
    sceneLayers,
    resolveUrl,
    urlCacheVersion,
    videoMetaVersion,
    decodedSlotKeys,
    decoderVersion,
    currentTimeMs,
    sceneCanvas,
    mediaTracks,
    previewClips,
    tempo
  ]);

  const selectedReframe = useMemo(() => {
    if (!selectedClipId) return null;
    const clip = clipById.get(selectedClipId);
    if (!clip?.reframe || !isClipActive(clip, currentTimeMs)) return null;
    const sourceMs = clipSourceMsAt(clip, currentTimeMs);
    const track = clip.reframe.trackId
      ? mediaTracks.find((candidate) => candidate.id === clip.reframe?.trackId)
      : undefined;
    const activeReframe = renderableReframe(clip, track);
    if (!activeReframe) return null;
    const sampled = sampleReframeAt(activeReframe, sourceMs, track);
    const sourceWidth =
      activeReframe.sourceWidth ?? clip.width ?? sequenceWidth;
    const sourceHeight =
      activeReframe.sourceHeight ?? clip.height ?? sequenceHeight;
    const crop =
      resolveReframeCrop(
        activeReframe,
        sourceMs,
        { width: sourceWidth, height: sourceHeight },
        sceneCanvas,
        track
      ) ??
      clip.crop ??
      UNCROPPED;
    const layer = sceneLayers.find((candidate) => candidate.clipId === clip.id);
    return {
      clipId: clip.id,
      sourceMs,
      x: sampled.x,
      y: sampled.y,
      zoom: sampled.zoom,
      crop,
      transform: layer?.transform,
      parentMatrix: layer?.parentMatrix,
      sourceWidth,
      sourceHeight
    };
  }, [
    clipById,
    currentTimeMs,
    mediaTracks,
    sceneCanvas,
    sceneLayers,
    selectedClipId,
    sequenceHeight,
    sequenceWidth
  ]);

  // The pool effect below is keyed on `currentTimeMs` (React state), which
  // only advances on scene bumps — so during one long clip, an upcoming
  // clip's cold-pool preload would never fire before its boundary. This
  // ticks a counter every 2s while playing purely to re-run that effect;
  // every write inside it is already same-value-guarded (see the
  // `data-asset` checks), so the extra evaluations are cheap no-ops for
  // slots that are already correctly bound.
  const [preloadTick, setPreloadTick] = useState(0);
  useEffect(() => {
    if (!isPlaying) return;
    const id = window.setInterval(() => setPreloadTick((t) => t + 1), PRELOAD_TICK_MS);
    return () => window.clearInterval(id);
  }, [isPlaying]);

  // Drive the HTMLVideoElement pool (src/seek/play state). Same logic as
  // before, just without setting display/zIndex/blendMode — those are owned
  // by the GPU compositor now.
  useLayoutEffect(() => {
    if (!poolReady) return;
    const pool = videoRefs.current;
    try {
      const seekAfterMetadata = (el: HTMLVideoElement, seek: () => void): void => {
        metadataSeekCleanups.current.get(el)?.();
        metadataSeekCleanups.current.delete(el);
        if (el.readyState >= 1) {
          seek();
          return;
        }
        const onMetadata = (): void => {
          metadataSeekCleanups.current.delete(el);
          seek();
        };
        el.addEventListener("loadedmetadata", onMetadata, { once: true });
        metadataSeekCleanups.current.set(el, () => el.removeEventListener("loadedmetadata", onMetadata));
      };
      // Stable (clip, asset)→hot-slot binding. Reuse existing assignments first,
      // then fill empty slots for newly-active pairs. Slots whose pair is no
      // longer active become free for reuse.
      const usedSlots = bindVideoSlots(
        elementVideoSlots,
        clipSlotMap.current,
        DECODE_POOL_SIZE
      );
      const promotedKeys = new Set<string>();

      for (const slot of elementVideoSlots) {
        const key = videoSlotKey(slot.clipId, slot.assetUrl);
        const binding = clipSlotMap.current.get(key);
        if (binding) {
          if (preparedSlotMap.current.has(key)) {
            const displaced = pool[binding.index];
            if (displaced) {
              metadataSeekCleanups.current.get(displaced)?.();
              metadataSeekCleanups.current.delete(displaced);
              seekReadyCleanups.current.get(displaced)?.();
              seekReadyCleanups.current.delete(displaced);
              pendingVideoPlays.current.delete(displaced);
              displaced.pause();
            }
          }
          if (promotePreparedVideoSlot(key, binding.index, preparedSlotMap.current, pool)) {
            promotedKeys.add(key);
          }
        }
      }

      elementVideoSlots.forEach((slot) => {
        const key = videoSlotKey(slot.clipId, slot.assetUrl);
        const binding = clipSlotMap.current.get(key);
        if (binding === undefined || binding.index >= pool.length) return;
        const el = pool[binding.index];
        el.dataset.clipId = slot.clipId;

        const sourceChanged = el.getAttribute("data-asset") !== slot.assetUrl;
        if (sourceChanged) {
          metadataSeekCleanups.current.get(el)?.();
          metadataSeekCleanups.current.delete(el);
          seekReadyCleanups.current.get(el)?.();
          seekReadyCleanups.current.delete(el);
          pendingVideoPlays.current.delete(el);
          videoFrameCleanups.current.get(el)?.();
          el.src = slot.assetUrl;
          el.setAttribute("data-asset", slot.assetUrl);
          el.load();
          // `videoWidth` is 0 until metadata arrives, and the gizmo memo reads
          // it. Without a render here it stays hidden until something else
          // re-renders (a click-seek onto a new clip changes nothing else).
          el.addEventListener(
            "loadedmetadata",
            () => setVideoMetaVersion((v) => v + 1),
            { once: true }
          );
          videoFrameCleanups.current.set(el, trackPreviewVideoFrames(el, () => {
            if (previewVideoFrameReady(el)) {
              const pendingPlay = pendingVideoPlays.current.get(el);
              if (pendingPlay) {
                pendingVideoPlays.current.delete(el);
                seekReadyCleanups.current.get(el)?.();
                seekReadyCleanups.current.delete(el);
                pendingPlay();
              }
            }
            if (!isPlayingRef.current) renderFrameRef.current();
          }));
          const bindingTimeMs = isPlaying ? getTimeMs() : currentTimeMs;
          expectPreviewVideoFrame(
            el,
            slot.baked
              ? bakedClipSourceTimeSec(slot.clip, bindingTimeMs)
              : previewClipSourceTimeSec(slot.clip, bindingTimeMs)
          );
        }

        const clip = slot.clip;
        // If the speed change has been baked into the asset, the asset already
        // plays at the right rate; otherwise the source media is at original
        // speed and 1 timeline second consumes `rate` source seconds.
        const rate = sourceRate(clip);
        // A remapped clip has no constant rate to hand the element: the curve can
        // hold, accelerate, or run backwards, and `playbackRate` is positive-only.
        // Its element stays paused and is seeked to the curve instead — here on
        // every scene bump, and once per rAF tick while playing (below).
        // A reverse or extreme shuttle rate is not one an element can play at,
        // so it is scrubbed the same way.
        const remapped =
          hasTimeRemap(clip) ||
          videoRateMode(slot.baked ? 1 : rate, globalRate).mode === "scrub";
        const elementRate = slot.baked ? globalRate : rate * globalRate;

        // Setting currentTime before HAVE_METADATA is silently clamped to 0 and
        // a subsequent play() can reject with AbortError. Defer until the
        // element reports metadata; the latest slot closure runs then.
        const applySeek = () => {
          try {
            if (el.readyState < 1) return;
            // While playing, `currentTimeMs` (sceneTimeMs) is frozen between
            // scene bumps — the 2s preload-tick re-run of this effect would
            // otherwise seek the element BACKWARD to that stale position once
            // the video's own clock has drifted past the 0.15s threshold.
            // Read the live transient playhead instead, and do it here (at
            // call time, not effect-run time) so the loadedmetadata-deferred
            // path also gets a fresh value rather than a stale closure.
            const atMs = isPlaying ? getTimeMs() : currentTimeMs;
            const rawTargetSec = slot.baked
              ? bakedClipSourceTimeSec(clip, atMs)
              : previewClipSourceTimeSec(clip, atMs);
            const targetSec = rawTargetSec;
            // A remapped element never runs on its own clock, so its position is
            // always wrong by more than a playing element's tolerance would allow.
            const toleranceSec = promotedKeys.has(key) || sourceChanged
              ? 0.5 / Math.max(1, sequenceFps)
              : isPlaying && !remapped ? 0.15 : 0.04;
            el.playbackRate = remapped ? 1 : clampVideoRate(elementRate);
            const play = (): void => {
              if (!isPlayingRef.current || !clockAdvancingRef.current || el.dataset.clipId !== slot.clipId || el.getAttribute("data-asset") !== slot.assetUrl) return;
              void el.play().catch((error: unknown) => {
                // A seek, pause or source replacement intentionally cancels play().
                if (
                  error instanceof DOMException &&
                  error.name === "AbortError"
                )
                  return;
                onFailure({
                  stage: "video-play",
                  resourceId: slot.clipId,
                  error
                });
              });
            };
            if (Math.abs(el.currentTime - targetSec) > toleranceSec) {
              expectPreviewVideoFrame(el, targetSec);
              if (isPlaying && !remapped) {
                seekReadyCleanups.current.get(el)?.();
                const onSeeked = (): void => {
                  markPreviewVideoSeeked(el);
                  if (pendingVideoPlays.current.has(el) && (previewVideoFrameGeneration(el) === undefined || previewVideoFrameReady(el))) {
                    pendingVideoPlays.current.delete(el);
                    seekReadyCleanups.current.delete(el);
                    play();
                  }
                };
                el.addEventListener("seeked", onSeeked, { once: true });
                seekReadyCleanups.current.set(el, () => el.removeEventListener("seeked", onSeeked));
                pendingVideoPlays.current.set(el, play);
              }
              el.currentTime = targetSec;
            }
            if (isPlaying && !remapped && clockAdvancingRef.current && el.paused && !el.seeking && !pendingVideoPlays.current.has(el)) {
              play();
            } else if ((!isPlaying || remapped) && !el.paused) {
              el.pause();
            }
          } catch (error) {
            onFailure({ stage: "video-seek", resourceId: slot.clipId, error });
          }
        };

        seekAfterMetadata(el, applySeek);
      });

      // Pause unused hot-pool slots so their decoders go idle.
      for (let i = 0; i < DECODE_POOL_SIZE; i++) {
        if (usedSlots.has(i)) continue;
        const el = pool[i];
        if (el) {
          seekReadyCleanups.current.get(el)?.();
          seekReadyCleanups.current.delete(el);
          pendingVideoPlays.current.delete(el);
          metadataSeekCleanups.current.get(el)?.();
          metadataSeekCleanups.current.delete(el);
        }
        if (el && !el.paused) el.pause();
      }

      // Preload upcoming clips into cold pool slots. Sorted soonest-first so
      // that with more than COLD_POOL_SIZE upcoming clips, the ones closest to
      // the playhead win the slots (array order is otherwise arbitrary).
      const preloadTimeMs = isPlaying ? getTimeMs() : currentTimeMs;
      const upcomingVideoClips = previewClips
        .filter(
          (c) =>
            (c.mediaType === "video" || c.mediaType === "overlay") &&
            isClipUpcoming(c, preloadTimeMs)
        )
        .sort((a, b) => a.startMs - b.startMs);
      const upcoming: ActiveVideoSlot[] = [];
      for (const clip of upcomingVideoClips) {
        for (const assetId of upcomingVideoAssetIds(clip)) {
          loadAsset(assetId);
          const url = resolveUrl(assetId);
          if (!url) continue;
          // A clip on the WebCodecs path prepares its decoder instead.
          if (
            wantsDecodedVideo({ proxy: isProxyAsset(assetId) }, previewDecoder) &&
            !decodedPoolRef.current?.isFallback(url)
          ) {
            continue;
          }
          upcoming.push({ clip, clipId: clip.id, assetUrl: url });
        }
      }
      const requests = upcoming.slice(0, COLD_POOL_SIZE);
      bindPreparedVideoSlots(requests, preparedSlotMap.current, DECODE_POOL_SIZE, pool.length);
      for (const slot of requests) {
        const key = videoSlotKey(slot.clipId, slot.assetUrl);
        const index = preparedSlotMap.current.get(key);
        if (index === undefined) continue;
        const el = pool[index];
        if (!el) continue;
        el.dataset.clipId = slot.clipId;
        const sourceChanged = el.getAttribute("data-asset") !== slot.assetUrl;
        if (sourceChanged) {
          metadataSeekCleanups.current.get(el)?.();
          metadataSeekCleanups.current.delete(el);
          seekReadyCleanups.current.get(el)?.();
          seekReadyCleanups.current.delete(el);
          pendingVideoPlays.current.delete(el);
          videoFrameCleanups.current.get(el)?.();
          el.src = slot.assetUrl;
          el.setAttribute("data-asset", slot.assetUrl);
          el.load();
          videoFrameCleanups.current.set(el, trackPreviewVideoFrames(el, () => {
            if (previewVideoFrameReady(el)) {
              const pendingPlay = pendingVideoPlays.current.get(el);
              if (pendingPlay) {
                pendingVideoPlays.current.delete(el);
                seekReadyCleanups.current.get(el)?.();
                seekReadyCleanups.current.delete(el);
                pendingPlay();
              }
            }
            if (!isPlayingRef.current) renderFrameRef.current();
          }));
          expectPreviewVideoFrame(el, previewClipSourceTimeSec(slot.clip, slot.clip.startMs));
        }
        seekAfterMetadata(el, () => {
          try {
            const targetSec = previewClipSourceTimeSec(slot.clip, slot.clip.startMs);
            if (Math.abs(el.currentTime - targetSec) > 0.001) {
              expectPreviewVideoFrame(el, targetSec);
              el.currentTime = targetSec;
            }
          } catch (error) {
            onFailure({ stage: "video-seek", resourceId: slot.clipId, error });
          }
        });
      }
    } catch (error) {
      onFailure({ stage: "video-pool", error });
    }
  }, [
    onFailure,
    poolReady,
    elementVideoSlots,
    currentTimeMs,
    isPlaying,
    getTimeMs,
    previewClips,
    sequenceFps,
    resolveUrl,
    loadAsset,
    isProxyAsset,
    previewDecoder,
    decoderVersion,
    // Not read directly — bumped every 2s during playback purely to
    // re-evaluate cold-pool preloads mid-clip (see the effect above).
    preloadTick,
    globalRate
  ]);

  // Hold WebCodecs decoders for the active decoded clips and for the ones
  // that start within the lookahead, and decode each upcoming clip's first
  // frame before its cut (D6). Paused, each active source decodes the exact
  // frame for the playhead and the preview redraws when it lands (D4).
  useEffect(() => {
    const pool = decodedPoolRef.current;
    if (!pool) return;
    const nowMs = isPlaying ? getTimeMs() : currentTimeMs;
    const requests: DecodedSourceRequest[] = decodedVideoSlots.map((slot) => ({
      key: videoSlotKey(slot.clipId, slot.assetUrl),
      url: slot.assetUrl,
      distanceMs: 0
    }));
    const upcoming: Array<{ key: string; url: string; clip: TimelineClip }> = [];
    const windowMs =
      (DECODER_LOOKAHEAD_MS + PRELOAD_TICK_MS) * Math.max(1, Math.abs(globalRate));
    for (const clip of previewClips) {
      if (clip.mediaType !== "video" && clip.mediaType !== "overlay") continue;
      const distanceMs = clip.startMs - nowMs;
      if (distanceMs <= 0 || distanceMs > windowMs) continue;
      for (const assetId of upcomingVideoAssetIds(clip)) {
        loadAsset(assetId);
        const url = resolveUrl(assetId);
        if (
          !url ||
          !wantsDecodedVideo({ proxy: isProxyAsset(assetId) }, previewDecoder) ||
          pool.isFallback(url)
        ) {
          continue;
        }
        const key = videoSlotKey(clip.id, url);
        requests.push({ key, url, distanceMs });
        upcoming.push({ key, url, clip });
      }
    }
    pool.retain(requests);
    for (const { key, url, clip } of upcoming) {
      const state = pool.state(key, url);
      if (state?.status === "ready" && !state.source.hasFrame()) {
        void state.source.seek(previewClipSourceTimeSec(clip, clip.startMs), "exact");
      }
    }
    if (isPlaying) return;
    for (const slot of decodedVideoSlots) {
      const state = pool.state(videoSlotKey(slot.clipId, slot.assetUrl), slot.assetUrl);
      if (state?.status !== "ready") continue;
      void state.source
        .seek(previewClipSourceTimeSec(slot.clip, currentTimeMs), "exact")
        .then(() => renderFrameRef.current());
    }
  }, [
    decodedVideoSlots,
    previewClips,
    currentTimeMs,
    isPlaying,
    getTimeMs,
    globalRate,
    resolveUrl,
    loadAsset,
    isProxyAsset,
    previewDecoder,
    decoderVersion,
    preloadTick
  ]);

  // Resolve / preload image elements for image layers.
  const ensureImageElement = useCallback(
    (url: string): HTMLImageElement | null => {
      if (!url) return null;
      const cache = imageElementCache.current;
      const cached = cache.get(url);
      if (cached) {
        // LRU touch (delete+reinsert) is only needed when eviction is
        // imminent. While the cache has spare capacity nothing is ever
        // evicted, so skip the churn on this per-layer, per-frame hot path.
        if (cache.size >= IMAGE_CACHE_MAX) {
          cache.delete(url);
          cache.set(url, cached);
        }
        return cached.complete && cached.naturalWidth > 0 ? cached : null;
      }
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.decoding = "async";
      img.onload = () => {
        // Trigger a re-render on first decode so the compositor picks it up.
        if (alive.current) {
          setUrlCacheVersion((v) => v + 1);
        }
      };
      img.onerror = () =>
        onFailure({
          stage: "image",
          error: new Error("Preview image could not be decoded")
        });
      img.src = url;
      imageElementCache.current.set(url, img);
      // Evict least-recently-used entries until under the cap.
      while (imageElementCache.current.size > IMAGE_CACHE_MAX) {
        const oldestKey = imageElementCache.current.keys().next().value;
        if (oldestKey === undefined || oldestKey === url) break;
        imageElementCache.current.delete(oldestKey);
      }
      return null;
    },
    [onFailure]
  );

  /**
   * The frame's layer list, resolved at `atMs` through the shared mapping every
   * host uses. What this owns is only where a layer's pixels come from — a
   * pooled `<video>`, a decoded `<img>`, a rasterized bitmap.
   */
  const framePrecompositesRef = useRef(precomposites);
  const frameAdjustmentsRef = useRef<{
    atMs: number;
    tracks: readonly unknown[];
    clips: readonly TimelineClip[];
    adjustments: ReturnType<typeof computeActiveLayersWithHorizon>["adjustments"];
  } | null>(null);
  const buildLayers = useCallback(
    (atMs: number, frameTimeMs = atMs, sampleIndex = 0, sampleCount = 1): CompositeLayer[] => {
      const bitmapFrame = new BitmapFrameScope();
      pendingDecodedLayersRef.current = 0;
      pendingBitmapFramesRef.current.push(bitmapFrame);
      const pool = videoRefs.current;
      const cache = animCacheRef.current;
      // A cut is the one thing whose picture changes every tick while the
      // active clip set stands still, and its record is resolved by the scene
      // model rather than sampled here — so while one is running the scene is
      // re-derived at the drawn time instead of reused from the last boundary.
      const recomputed = sceneRequiresPerFrameResolution(sceneLayers, animatedLayout, precomposites, previewClips) || sampleCount > 1
        ? computeActiveLayersWithHorizon(tracks, previewClips, atMs, {
            maxVideoLayers: HOT_POOL_SIZE,
            canvas: sceneCanvas,
            animationCache: cache,
            model3dBakeHash,
            mediaTracks,
            camera2d,
            tempo,
            layerTimeMs: (clip) => layerShutterTime(clip, frameTimeMs, sampleIndex, sampleCount, 1000 / Math.max(1, sequenceFps), undefined)
          })
        : null;
      framePrecompositesRef.current = recomputed
        ? buildCompositePrecomposites(recomputed.precomposites)
        : precomposites;
      // Adjustments are resolved at the frame time, not a layer's shutter
      // time, so this resolve already holds the ones `buildAdjustments` asks
      // for next: handing them over saves resolving the scene twice a frame.
      frameAdjustmentsRef.current = recomputed
        ? { atMs, tracks, clips: previewClips, adjustments: recomputed.adjustments }
        : null;
      const layers =
        recomputed === null
          ? sceneLayers
          : matteViewEnabled
            ? matteOnlyLayers(recomputed.layers, selectedClipId)
            : recomputed.layers;
      const layerTime = (layer: ActiveLayer): number =>
        layerShutterTime(layer.clip, frameTimeMs, sampleIndex, sampleCount, 1000 / Math.max(1, sequenceFps), undefined);

      const resolveSource = (
        layer: ActiveLayer,
        anim: AnimatedLayerProps
      ): ResolvedCompositeSource | null => {
        if (layer.kind === "caption") {
          if (!layer.caption) return null;
          const bitmap = captionRasterizerRef.current.rasterize(
            layer.caption,
            sequenceWidth,
            sequenceHeight,
            bitmapFrame
          );
          return bitmap ? { source: bitmap, untransformed: true } : null;
        }
        if (layer.kind === "text") {
          if (!anim.textStyle) return null;
          // Staggered per-word motion is drawn into the raster itself; block
          // animations still resolve at the layer.
          const stagger = resolveTextStaggerContext(
            layer.clip,
            layerTime(layer),
            sceneCanvas,
            cache,
            tempo
          );
          const bitmap = textRasterizerRef.current.rasterize(
            anim.textStyle,
            sequenceWidth,
            sequenceHeight,
            stagger,
            bitmapFrame,
            windowedRastersRef.current ? rasterWindowMargin(layer, anim) : undefined
          );
          return bitmap
            ? { source: bitmap, window: frameWindow(textRasterizerRef.current.windowOf(bitmap)) }
            : null;
        }
        if (layer.kind === "shape") {
          // The animated style carries a driven trim range; without it a trim
          // animation would rasterize its first frame and hold.
          const shapeStyle = anim.shapeStyle ?? layer.shapeStyle;
          if (!shapeStyle) return null;
          const bitmap = shapeRasterizerRef.current.rasterize(
            shapeStyle,
            sequenceWidth,
            sequenceHeight,
            bitmapFrame,
            windowedRastersRef.current ? rasterWindowMargin(layer, anim) : undefined
          );
          return bitmap
            ? { source: bitmap, window: frameWindow(shapeRasterizerRef.current.windowOf(bitmap)) }
            : null;
        }

        if (layer.kind === "model3d") {
          // A gesture in flight replaces the style's camera, and the animation
          // channels still fold on top of it, so the drag shows exactly the
          // picture its commit will produce.
          const dragged =
            orbitPose && orbitPose.clipId === layer.clipId && layer.model3dStyle
              ? {
                  ...layer,
                  model3dStyle: {
                    ...layer.model3dStyle,
                    camera: orbitPose.camera
                  }
                }
              : layer;
          // Rendered at the sequence resolution, the space the export renders
          // in, so the preview and the exported file frame the model alike.
          const canvas = model3dSource.frame(dragged, anim, {
            width: sequenceWidth,
            height: sequenceHeight
          });
          return canvas ? { source: canvas } : null;
        }

        const url = resolveUrl(layer.assetId);
        if (!url) return null;
        if (layer.kind === "image") {
          const img = ensureImageElement(url);
          return img ? { source: img } : null;
        }
        const read = (clipId: string, sourceSec: number): ResolvedCompositeSource["source"] | null => {
          const key = videoSlotKey(clipId, url);
          if (decodedSlotKeys.has(key)) {
            const state = decodedPoolRef.current?.state(key, url);
            return state?.status === "ready" ? state.source.frameAt(sourceSec) : null;
          }
          const binding = clipSlotMap.current.get(key);
          const el = binding === undefined ? undefined : pool[binding.index];
          return el && el.videoWidth > 0 ? el : null;
        };
        const sourceSec = layer.bakeSourceTimeSec ?? previewClipSourceTimeSec(layer.clip, layerTime(layer));
        const source = read(layer.clipId, sourceSec);
        if (!source) { pendingDecodedLayersRef.current += 1; return null; }
        if (layer.clip.mediaType !== "video" || !hasTemporalDenoise(anim.effects ?? layer.effects)) return {source};
        const times = denoiseSourceTimes(layer.clip, sourceSec * 1000);
        const before = read(denoiseSlotId(layer.clipId, "before"), times.before / 1000);
        const after = read(denoiseSlotId(layer.clipId, "after"), times.after / 1000);
        if (!before || !after) { pendingDecodedLayersRef.current += 1; return null; }
        return {source, temporalSources: {before, after}};
      };

      const frameWindow = (window: RasterWindow | undefined): FrameSourceWindow | undefined =>
        window && { x: window.x, y: window.y, frameWidth: sequenceWidth, frameHeight: sequenceHeight };

      const compositeLayers = buildCompositeLayers(layers, {
        atMs,
        atMsForLayer: layerTime,
        canvas: sceneCanvas,
        animationCache: cache,
        tracking: { mediaTracks, clips: previewClips, tempo },
        resolveSource
      });
      publishBitmapCacheMetrics(true);

      return compositeLayers;
    },
    [
      sceneLayers,
      precomposites,
      animatedLayout,
      tracks,
      previewClips,
      mediaTracks,
      camera2d,
      tempo,
      ensureImageElement,
      resolveUrl,
      model3dSource,
      orbitPose,
      sceneCanvas,
      sequenceWidth,
      sequenceHeight,
      sequenceFps,
      matteViewEnabled,
      selectedClipId,
      decodedSlotKeys,
      decoderVersion
    ]
  );

  const presented = useRef(false);
  const presenting = useRef(false);
  const paintingBlur = useRef(false);
  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (!presented.current)
        onFailure({
          stage: "renderer-timeout",
          error: new Error(
            "Preview did not produce a ready frame within 30 seconds"
          )
        });
    }, 30_000);
    return () => window.clearTimeout(timer);
  }, [onFailure]);
  const renderFrame = useCallback(() => {
    if (!gpuReady) return;
    const compositor = compositorRef.current;
    if (!compositor) return;
    const blurCanvas = blurCanvasRef.current;
    const frameTimeMs = currentTimeMsRef.current;
    const frameMs = 1000 / Math.max(1, sequenceFps);
    const frameBlur = resolveFrameMotionBlur(previewClips, undefined, frameTimeMs, frameMs, tracks);
    if (frameBlur.samplesPerFrame > 1 && blurCanvas) {
      if (paintingBlur.current) return;
      const ctx = blurCanvas.getContext("2d");
      const source = canvasRef.current;
      if (!ctx || !source) return;
      paintingBlur.current = true;
      const samples = motionBlurSampleTimes(frameTimeMs, frameMs, frameBlur);
      const geometry = { canvasWidth: blurCanvas.width, canvasHeight: blurCanvas.height };
      void (async () => {
        seedBlurAccumulation(ctx, geometry);
        for (const [index, sampleMs] of samples.entries()) {
          const shutterLayers = computeActiveLayers(tracks, previewClips, sampleMs, {
            maxVideoLayers: HOT_POOL_SIZE,
            canvas: sceneCanvas,
            animationCache: animCacheRef.current,
            model3dBakeHash,
            mediaTracks,
            camera2d,
            tempo,
            layerTimeMs: (clip) => layerShutterTime(clip, frameTimeMs, index, samples.length, frameMs, undefined)
          });
          const sought = new Set<string>();
          for (const layer of [...shutterLayers, ...sceneLayers]) {
            if (layer.kind !== "video" || !layer.assetId) continue;
            const url = resolveUrl(layer.assetId);
            if (!url) continue;
            const key = videoSlotKey(layer.clipId, url);
            if (sought.has(key)) continue;
            sought.add(key);
            const decoded = decodedPoolRef.current?.state(key, url);
            if (decoded?.status === "ready") {
              const layerTimeMs = layerShutterTime(layer.clip, frameTimeMs, index, samples.length, frameMs, undefined);
              await decoded.source.seek(previewClipSourceTimeSec(layer.clip, layerTimeMs), "exact");
              continue;
            }
            const binding = clipSlotMap.current.get(key);
            const video = binding === undefined ? undefined : videoRefs.current[binding.index];
            if (!video || video.readyState < 1) continue;
            const layerTimeMs = layerShutterTime(layer.clip, frameTimeMs, index, samples.length, frameMs, undefined);
            const sourceSec = layer.bakeSourceTimeSec ?? previewClipSourceTimeSec(layer.clip, layerTimeMs);
            await seekPreviewShutterFrame(video, sourceSec, layer.clipId);
          }
          for (const slot of activeVideoSlotsRef.current.values()) {
            if (!isDenoiseSourceClip(slot.clip)) continue;
            const key = videoSlotKey(slot.clipId, slot.assetUrl);
            const time = layerShutterTime(slot.clip, frameTimeMs, index, samples.length, frameMs, undefined);
            const sourceSec = previewClipSourceTimeSec(slot.clip, time);
            const decoded = decodedPoolRef.current?.state(key, slot.assetUrl);
            if (decoded?.status === "ready") { await decoded.source.seek(sourceSec, "exact"); continue; }
            const binding = clipSlotMap.current.get(key);
            const video = binding === undefined ? undefined : videoRefs.current[binding.index];
            if (video && video.readyState >= 1) await seekPreviewShutterFrame(video, sourceSec, slot.clipId);
          }
          try {
            compositor.setLayers(
              buildLayersRef.current(sampleMs, frameTimeMs, index, samples.length),
              framePrecompositesRef.current,
              buildAdjustmentsRef.current(sampleMs)
            );
            compositor.render();
            await compositor.flush();
            accumulateBlurSample(ctx, source, 1 / samples.length, geometry);
          } finally {
            releaseBitmapFrames();
          }
        }
        if (!presented.current && alive.current) {
          presented.current = true;
          containerRef.current?.setAttribute("data-preview-ready", "true");
          onReady();
        }
      })().catch((error: unknown) => onFailure({ stage: "renderer-frame", error }))
        .finally(() => { paintingBlur.current = false; });
      return;
    }
    try {
      const layers = buildLayersRef.current(currentTimeMsRef.current);
      if (!shouldCompositeScene(layers.length, pendingDecodedLayersRef.current)) {
        return;
      }
      compositor.setLayers(
        layers,
        framePrecompositesRef.current,
        buildAdjustmentsRef.current(currentTimeMsRef.current)
      );
      compositor.render();
      releaseBitmapFrames();
      if (
        !presented.current &&
        !presenting.current &&
        [...clipSlotMap.current.values()].every((binding) => {
          const video = videoRefs.current[binding.index];
          return video && video.readyState >= 2 && !video.seeking;
        }) &&
        decodedVideoSlotsRef.current.every((slot) => {
          const state = decodedPoolRef.current?.state(
            videoSlotKey(slot.clipId, slot.assetUrl),
            slot.assetUrl
          );
          return state?.status === "fallback" || (state?.status === "ready" && state.source.hasFrame());
        }) &&
        [...assetUrlCache.current.values()].every(
          (entry) => entry.status === "resolved"
        ) &&
        [...imageElementCache.current.values()].every(
          (image) => image.complete && image.naturalWidth > 0
        )
      ) {
        presenting.current = true;
        void compositor
          .flush()
          .then(() => {
            presented.current = true;
            if (alive.current) {
              containerRef.current?.setAttribute("data-preview-ready", "true");
              onReady();
            }
          })
          .catch((error: unknown) =>
            onFailure({ stage: "renderer-present", error })
          );
      }
    } catch (error) {
      onFailure({ stage: "renderer-frame", error });
    } finally {
      releaseBitmapFrames();
    }
  }, [gpuReady, onFailure, onReady, previewBlur, sequenceFps, sceneLayers, resolveUrl, tracks, previewClips, sceneCanvas, model3dBakeHash, mediaTracks, camera2d, tempo]);
  renderFrameRef.current = renderFrame;

  // Latest-frame builder ref so renderFrame and the rAF loop can always call
  // the current buildLayers without listing it as a dep (it changes identity
  // every clock tick, which would tear down effects every frame). The groups
  // that composite their children ride along for the same reason.
  const buildLayersRef = useRef(buildLayers);
  buildLayersRef.current = buildLayers;
  const precompositesRef = useRef(precomposites);
  precompositesRef.current = precomposites;
  const hasAnimatedAdjustments = previewClips.some((clip) => clip.mediaType === "adjustment" && (clip.animations?.length || hasClipFade(clip) || hasAnimatedGrain(clip.effects)));
  const hasAnimatedAdjustmentsRef = useRef(hasAnimatedAdjustments);
  hasAnimatedAdjustmentsRef.current = hasAnimatedAdjustments;
  const adjustmentsRef = useRef(adjustments);
  adjustmentsRef.current = adjustments;
  const buildAdjustments = (atMs: number) => {
    if (!hasAnimatedAdjustments) return adjustments;
    const resolved = frameAdjustmentsRef.current;
    if (resolved && resolved.atMs === atMs && resolved.tracks === tracks && resolved.clips === previewClips) {
      return buildCompositeAdjustments(resolved.adjustments);
    }
    return buildCompositeAdjustments(computeActiveLayersWithHorizon(tracks, previewClips, atMs, {
      maxVideoLayers: HOT_POOL_SIZE,
      canvas: sceneCanvas,
      animationCache: animCacheRef.current,
      model3dBakeHash,
      mediaTracks,
      camera2d,
      tempo
    }).adjustments);
  };
  const buildAdjustmentsRef = useRef(buildAdjustments);
  buildAdjustmentsRef.current = buildAdjustments;

  // One-shot render whenever scene state changes (paused mode + scrubbing +
  // inspector edits). `buildLayers` is the dep that matters: its identity
  // changes whenever the active-layer set does — a clip's effects (colour
  // sliders), transform, opacity, or the layer set itself — so editing a
  // property while paused re-composites the preview in realtime. While
  // playing the rAF loop owns rendering, so skip this redundant pass.
  useEffect(() => {
    if (isPlaying) return;
    renderFrame();
  }, [renderFrame, isPlaying, buildLayers]);

  // A paused scrub sets el.currentTime, which decodes the target frame
  // asynchronously — so the one-shot render above runs before the frame is
  // ready and paints a stale (or empty) texture. Re-composite once each video
  // element fires `seeked`, when the decoded frame is actually available.
  // `loadeddata` matters too: a clip whose target time equals the element's
  // current time (e.g. the playhead sits at the clip's first frame) never
  // seeks, so without it the freshly loaded video stays unpainted until the
  // next scrub.
  useEffect(() => {
    if (!poolReady) return;
    const pool = videoRefs.current;
    const onFrameReady = (event: Event) => {
      if (event.target instanceof HTMLVideoElement) markPreviewVideoSeeked(event.target);
      renderFrame();
    };
    pool.forEach((el) => {
      el.addEventListener("seeked", onFrameReady);
      el.addEventListener("loadeddata", onFrameReady);
    });
    // Metadata/data can arrive between pool binding and effect installation.
    renderFrame();
    return () => {
      pool.forEach((el) => {
        el.removeEventListener("seeked", onFrameReady);
        el.removeEventListener("loadeddata", onFrameReady);
      });
    };
  }, [poolReady, renderFrame]);

  // Stable refs so the playback rAF loop reads the latest closures without
  // re-subscribing (which would tear down + restart the loop every render).
  const sceneSignatureRef = useRef(sceneSignature);
  sceneSignatureRef.current = sceneSignature;
  const getTimeMsRef = useRef(getTimeMs);
  getTimeMsRef.current = getTimeMs;

  // Latest `tracks`/`clips` identities, refreshed every render, so the rAF
  // loop (whose closure is only recreated when `[gpuReady, isPlaying]`
  // change) can detect a document mutation without re-subscribing.
  const latestTracksRef = useRef(tracks);
  latestTracksRef.current = tracks;
  const latestClipsRef = useRef(previewClips);
  latestClipsRef.current = previewClips;
  const animatedLayoutRef = useRef(animatedLayout);
  animatedLayoutRef.current = animatedLayout;
  const activeVideoClipsRef = useRef(new Map<string, TimelineClip>());
  activeVideoClipsRef.current = new Map(activeVideoSlots.map((slot) => [slot.clipId, slot.clip]));
  const activeVideoSlotsRef = useRef(new Map<string, (typeof activeVideoSlots)[number]>());
  activeVideoSlotsRef.current = new Map(
    activeVideoSlots.map((slot) => [videoSlotKey(slot.clipId, slot.assetUrl), slot])
  );

  // Change-horizon bookkeeping for the tick loop below: the `tracks`/`clips`
  // identities and playhead position the last signature+horizon computation
  // used, so steady-state frames can skip recomputing it entirely.
  const lastComputeTracksRef = useRef(tracks);
  const lastComputeClipsRef = useRef(previewClips);
  const lastLiveMsRef = useRef(0);
  const lastNextChangeMsRef = useRef(Number.NEGATIVE_INFINITY);

  // While playing, drive a rAF loop off the TRANSIENT playhead (`getTimeMs`),
  // not React state. It (a) bumps the React scene only when the active clip
  // set changes — so we re-bind the video pool / placeholders at boundaries
  // without re-rendering on every steady frame, and (b) re-composites with a
  // dirty flag so a static (image/caption only) scene doesn't burn GPU work.
  useEffect(() => {
    if (!gpuReady || !isPlaying) return;
    const compositor = compositorRef.current;
    if (!compositor) return;

    let raf = 0;
    // Seed with the current scene so the first playing frame doesn't trigger a
    // spurious scene bump. Also seeds the change horizon and the "last
    // computed at" bookkeeping the skip-check below relies on.
    const seedMs = getTimeMsRef.current();
    const seed = sceneSignatureRef.current(seedMs);
    let lastSignature = seed.signature;
    lastLiveMsRef.current = seedMs;
    lastNextChangeMsRef.current = seed.nextChangeMs;
    lastLayersRef.current = seed.layers;
    lastComputeTracksRef.current = latestTracksRef.current;
    lastComputeClipsRef.current = latestClipsRef.current;
    // Force a composite on the very first frame after play starts so any
    // pending texture uploads flush even before a video reports as playing.
    let forceRender = true;
    let lastTickLiveMs = seedMs;
    let lastClockMoveMs = Number.NEGATIVE_INFINITY;
    const seekLatency = new SeekLatencyTracker();
    const presentedGenerations = new Map<HTMLVideoElement, number>();
    /** The frame timestamp each decoded source drew last. */
    const presentedDecoded = new Map<string, number | null>();

    const tick = () => {
      try {
        const liveMs = getTimeMsRef.current();

        // Steady-state frames (no clip/caption-word boundary crossed, no seek,
        // no document mutation) skip re-deriving the scene entirely — the prior
        // horizon already proves the active set can't have changed.
        const needsRecompute =
          liveMs >= lastNextChangeMsRef.current ||
          liveMs < lastLiveMsRef.current ||
          latestTracksRef.current !== lastComputeTracksRef.current ||
          latestClipsRef.current !== lastComputeClipsRef.current;

        let setChanged = false;
        if (needsRecompute) {
          const result = sceneSignatureRef.current(liveMs);
          setChanged = result.signature !== lastSignature;
          lastSignature = result.signature;
          lastNextChangeMsRef.current = result.nextChangeMs;
          lastLayersRef.current = result.layers;
          lastComputeTracksRef.current = latestTracksRef.current;
          lastComputeClipsRef.current = latestClipsRef.current;
          if (setChanged) {
            setSceneTimeMs(liveMs);
          }
        }
        lastLiveMsRef.current = liveMs;

        // The master clock is advancing once the live position has moved
        // recently. A seek moves it once and then it holds until the audio
        // restart, so a stalled clock pauses the elements again.
        if (liveMs !== lastTickLiveMs) {
          lastTickLiveMs = liveMs;
          lastClockMoveMs = performance.now();
        }
        const clockAdvancing = isClockAdvancing(performance.now(), lastClockMoveMs);
        clockAdvancingRef.current = clockAdvancing;

        // Per-frame element sync. A scrubbed element (time remap, reverse or
        // extreme shuttle rate) is paused on purpose, since its curve is not a
        // playback rate, so nothing advances it between scene bumps: seek it
        // every tick. A playing element drifts from the clock after seeks,
        // loop wraps and rate changes, so it is compared with its target each
        // frame, hard-seeked past about a frame of error and nudged below that.
        // Either way a seek is new pixels: `el.paused` or the frame-generation
        // check would otherwise call the scene static.
        let remapSeeked = false;
        for (const [key, binding] of clipSlotMap.current) {
          const slot = activeVideoSlotsRef.current.get(key);
          const el = videoRefs.current[binding.index];
          if (!slot || !el || el.readyState < 1 || el.seeking) continue;
          const clip = slot.clip;
          const baseRate = slot.baked ? 1 : sourceRate(clip);
          const rateMode = hasTimeRemap(clip)
            ? ({ mode: "scrub" } as const)
            : videoRateMode(baseRate, globalRateRef.current);
          const targetSec = slot.baked
            ? bakedClipSourceTimeSec(clip, liveMs)
            : previewClipSourceTimeSec(clip, liveMs);
          if (rateMode.mode === "scrub") {
            if (!el.paused) el.pause();
            if (Math.abs(el.currentTime - targetSec) > 0.01) {
              expectPreviewVideoFrame(el, targetSec);
              el.currentTime = targetSec;
              if (previewVideoFrameGeneration(el) === undefined) remapSeeked = true;
            }
            continue;
          }
          const seekLeadSec = seekLatency.observe(el, performance.now(), el.currentTime);
          const decision = decideVideoDrift({
            elementSec: el.currentTime,
            targetSec,
            fps: sequenceFps,
            baseRate: clampVideoRate(rateMode.rate),
            seekLeadSec: clockAdvancing ? seekLeadSec : 0
          });
          if (decision.action === "seek") {
            expectPreviewVideoFrame(el, decision.toSec);
            el.currentTime = decision.toSec;
            seekLatency.begin(el, performance.now(), decision.toSec);
            if (previewVideoFrameGeneration(el) === undefined) remapSeeked = true;
          }
          if (el.playbackRate !== decision.rate) el.playbackRate = decision.rate;
          if (!clockAdvancing) {
            if (!el.paused) el.pause();
          } else if (
            el.paused &&
            !el.ended &&
            !pendingVideoPlays.current.has(el) &&
            el.readyState >= 2
          ) {
            el.play().catch((error: unknown) => {
              if (error instanceof DOMException && error.name === "AbortError") return;
              onFailure({ stage: "video-play", resourceId: slot.clipId, error });
            });
          }
        }

        // Decoded sources follow the clock without seeks of their own: a
        // forward clip decodes ahead of it, and a remapped, reversed or
        // extreme-rate clip decodes the one frame its curve names (D5, D7).
        let decodedDirty = false;
        const decodedPool = decodedPoolRef.current;
        for (const slot of decodedVideoSlotsRef.current) {
          const key = videoSlotKey(slot.clipId, slot.assetUrl);
          const state = decodedPool?.state(key, slot.assetUrl);
          if (state?.status !== "ready") continue;
          const clip = slot.clip;
          const baseRate = sourceRate(clip);
          const targetSec = previewClipSourceTimeSec(clip, liveMs);
          const rateMode = hasTimeRemap(clip)
            ? ({ mode: "scrub" } as const)
            : videoRateMode(baseRate, globalRateRef.current);
          if (rateMode.mode === "scrub") void state.source.seek(targetSec, "play");
          else state.source.advance(targetSec, rateMode.rate);
          if (presentedDecoded.get(key) !== state.source.peekFrameSec(targetSec)) {
            decodedDirty = true;
          }
        }

        // A frame needs re-compositing when the active set just changed, or when
        // any active video is decoding new pixels (i.e. actually playing). Pure
        // image/caption scenes are static between boundary changes, so skip the
        // redundant clear+blit — UNLESS a motion-design animation is in flight,
        // which changes transform/opacity every tick even with a cached layer set.
        let dirty = setChanged || forceRender || remapSeeked || decodedDirty;
        forceRender = false;
        if (!dirty) {
          const pool = videoRefs.current;
          for (const binding of clipSlotMap.current.values()) {
            const el = pool[binding.index];
            if (!el) continue;
            const generation = previewVideoFrameGeneration(el);
            if (generation !== undefined) {
              if (generation !== presentedGenerations.get(el) && !el.seeking) {
                dirty = true;
                break;
              }
            } else if (!el.paused && !el.ended && el.videoWidth > 0) {
              dirty = true;
              break;
            }
          }
        }
        // Cuts and Smart Reframe paths are resolved by the scene model. Neither
        // necessarily has a decoding video, so still scenes must also redraw.
        if (
          !dirty &&
          (sceneRequiresPerFrameResolution(lastLayersRef.current, animatedLayoutRef.current, precompositesRef.current, latestClipsRef.current) ||
            (adjustmentsRef.current.length > 0 && hasAnimatedAdjustmentsRef.current) ||
            hasActiveAnimation(
              lastLayersRef.current,
              liveMs,
              canvasSizeRef.current,
              animCacheRef.current,
              latestClipsRef.current,
              tempo
            ))
        ) {
          dirty = true;
        }

        if (dirty) {
          for (const binding of clipSlotMap.current.values()) {
            const el = videoRefs.current[binding.index];
            if (!el || el.seeking) continue;
            const generation = previewVideoFrameGeneration(el);
            if (generation !== undefined) presentedGenerations.set(el, generation);
          }
          for (const slot of decodedVideoSlotsRef.current) {
            const key = videoSlotKey(slot.clipId, slot.assetUrl);
            const state = decodedPool?.state(key, slot.assetUrl);
            if (state?.status === "ready") {
              presentedDecoded.set(
                key,
                state.source.peekFrameSec(previewClipSourceTimeSec(slot.clip, liveMs))
              );
            }
          }
          currentTimeMsRef.current = liveMs;
          if (previewBlur.samplesPerFrame > 1) {
            renderFrame();
          } else {
            const layers = buildLayersRef.current(liveMs);
            if (shouldCompositeScene(layers.length, pendingDecodedLayersRef.current)) {
              compositor.setLayers(
                layers,
                framePrecompositesRef.current,
                buildAdjustmentsRef.current(liveMs)
              );
              compositor.render();
            }
            releaseBitmapFrames();
          }
        }
        raf = requestAnimationFrame(tick);
      } catch (error) {
        onFailure({ stage: "renderer-playback", error });
      } finally {
        releaseBitmapFrames();
      }
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [gpuReady, isPlaying, onFailure, previewBlur, renderFrame, sequenceFps]);

  const hasAnything = sceneLayers.length > 0 || placeholderLayers.length > 0;

  const generatingClips = useMemo(
    () =>
      clips.filter(
        (c) => c.status === "generating" && isClipActive(c, currentTimeMs)
      ),
    [clips, currentTimeMs]
  );

  /**
   * 3D clips on screen whose bake this browser could not play. The badge is
   * the report: the picture is the live proxy, not the bake the document says
   * it plays.
   */
  const proxiedBakeClips = useMemo(
    () =>
      clips.filter(
        (c) =>
          isClipActive(c, currentTimeMs) &&
          undecodableBakes.some(
            (b) => b.assetId === c.model3dStyle?.bake?.assetId
          )
      ),
    [clips, currentTimeMs, undecodableBakes]
  );

  const staleActiveClips = useMemo(
    () =>
      clips.filter(
        (c) =>
          c.status === "stale" &&
          isClipActive(c, currentTimeMs) &&
          (c.mediaType === "video" ||
            c.mediaType === "overlay" ||
            c.mediaType === "image")
      ),
    [clips, currentTimeMs]
  );

  return (
    <div
      ref={containerRef}
      css={compositorStyles(theme)}
      data-testid="preview-compositor"
    >
      <div ref={frameRef} css={frameStyles}>
        <canvas ref={canvasRef} css={canvasStyles} aria-hidden />
        <canvas
          ref={blurCanvasRef}
          css={canvasStyles}
          style={{ position: "absolute", inset: 0, display: previewBlur.samplesPerFrame > 1 ? "block" : "none", pointerEvents: "none" }}
          aria-hidden
        />

        <div
          ref={poolContainerRef}
          style={{
            position: "absolute",
            width: 0,
            height: 0,
            overflow: "hidden",
            pointerEvents: "none"
          }}
        />

        {selectedGizmo && !selectedReframe && (
          <TransformGizmoOverlay
            clipId={selectedGizmo.clipId}
            transform={selectedGizmo.transform}
            displayTransform={selectedGizmo.displayTransform}
            parentMatrix={selectedGizmo.parentMatrix}
            crop={selectedGizmo.crop}
            sourceWidth={selectedGizmo.sourceWidth}
            sourceHeight={selectedGizmo.sourceHeight}
            sequenceWidth={sequenceWidth}
            sequenceHeight={sequenceHeight}
            frameWidth={frameSize.w}
            frameHeight={frameSize.h}
            onChange={(id, next) => {
              const start =
                gizmoStartClipRef.current?.id === id
                  ? gizmoStartClipRef.current
                  : clips.find((c) => c.id === id);
              if (!start) return;
              // A keyframed part writes a keyframe at the playhead, measured
              // from where the gesture began, as Premiere's Program monitor does.
              const relMs = currentTimeMsRef.current - start.startMs;
              const atMs =
                relMs >= 0 && relMs <= start.durationMs ? relMs : null;
              patchClip(id, gizmoTransformPatch(start, next, atMs));
              gizmoHistory.mark();
            }}
            onDragStart={() => {
              gizmoStartClipRef.current =
                clips.find((c) => c.id === selectedGizmo.clipId) ?? null;
              gizmoHistory.begin();
            }}
            onDragEnd={() => {
              gizmoStartClipRef.current = null;
              gizmoHistory.end();
            }}
          />
        )}

        {selectedReframe && (
          <ReframeFocusOverlay
            x={selectedReframe.x}
            y={selectedReframe.y}
            crop={selectedReframe.crop}
            transform={selectedReframe.transform}
            parentMatrix={selectedReframe.parentMatrix}
            sourceWidth={selectedReframe.sourceWidth}
            sourceHeight={selectedReframe.sourceHeight}
            sequenceWidth={sequenceWidth}
            sequenceHeight={sequenceHeight}
            frameWidth={frameSize.w}
            frameHeight={frameSize.h}
            onChange={(x, y) => {
              addClipReframeKeyframe(
                selectedReframe.clipId,
                selectedReframe.sourceMs,
                x,
                y,
                selectedReframe.zoom
              );
              gizmoHistory.mark();
            }}
            onDragStart={gizmoHistory.begin}
            onDragEnd={gizmoHistory.end}
          />
        )}

        {selectedGizmo &&
          !audition &&
          sceneLayers
            .filter(
              (layer) =>
                layer.clipId === selectedClipId &&
                layer.kind === "video" &&
                layer.assetId === clipById.get(selectedClipId)?.currentAssetId
            )
            .map((layer) => (
              <ClipTrackingOverlay
                key={`${layer.clipId}:${layer.assetId}`}
                clip={layer.clip}
                crop={layer.crop}
                transform={layer.transform}
                parentMatrix={layer.parentMatrix}
                sourceWidth={selectedGizmo.sourceWidth}
                sourceHeight={selectedGizmo.sourceHeight}
                sequenceWidth={sequenceWidth}
                sequenceHeight={sequenceHeight}
                frameWidth={frameSize.w}
                frameHeight={frameSize.h}
              />
            ))}

        {selectedClipId &&
          clipById.get(selectedClipId)?.mediaType === "model3d" && (
            <Model3DOrbitOverlay
              clip={clipById.get(selectedClipId)!}
              frameHeight={frameSize.h}
              onPreviewCamera={(camera) =>
                setOrbitPose(camera ? { clipId: selectedClipId, camera } : null)
              }
            />
          )}

        {placeholderLayers.map((layer) => (
          <div
            key={layer.clipId}
            style={{
              position: "absolute",
              inset: 0,
              zIndex: trackZ(layer.trackIndex)
            }}
          >
            <div css={placeholderLayerStyles(theme)}>
              <span style={{ fontSize: FONT_SIZE_SANS.title, opacity: 0.4 }}>
                ▭
              </span>
              <span style={{ fontSize: theme.fontSizeSmaller, opacity: 0.5 }}>
                {layer.name}
              </span>
            </div>
          </div>
        ))}

        {staleActiveClips.map((c) => (
          <div
            key={`stale-${c.id}`}
            css={overlayBadgeStyles(theme, theme.vars.palette.warning.dark)}
            style={{ zIndex: PREVIEW_OVERLAY_Z.badge }}
          >
            {t("i18n-next112-timeline.preview.stale")}
          </div>
        ))}

        {proxiedBakeClips.map((c) => (
          <div
            key={`bake-${c.id}`}
            css={overlayBadgeStyles(theme, theme.vars.palette.warning.dark)}
            style={{ zIndex: PREVIEW_OVERLAY_Z.badge }}
          >
            {t("i18n-next112-timeline.preview.bakeUnplayable")}
          </div>
        ))}

        {generatingClips.length > 0 && (
          <MagicGenerationFill zIndex={PREVIEW_OVERLAY_Z.magicWash} />
        )}

        {generatingClips.map((c) => (
          <div
            key={`gen-${c.id}`}
            css={overlayBadgeStyles(theme, theme.vars.palette.info.dark)}
            style={{ zIndex: PREVIEW_OVERLAY_Z.badge }}
          >
            {t("i18n-next112-timeline.preview.generating")}
          </div>
        ))}

        {gpuFailed && (
          <div
            css={placeholderLayerStyles(theme)}
            style={{
              zIndex: Z_INDEX.raised,
              color: theme.vars.palette.warning.dark
            }}
          >
            <span style={{ fontSize: theme.fontSizeSmall }}>
              {t("i18n-next112-timeline.preview.renderingUnavailable")}
            </span>
          </div>
        )}

        {!hasAnything && !gpuFailed && (
          <div
            css={placeholderLayerStyles(theme)}
            style={{ zIndex: Z_INDEX.raised }}
          >
            {/* text.disabled is already the quiet tone. Fading it further
                left the caption unreadable on the stage. */}
            <span style={{ fontSize: FONT_SIZE_SANS.title, opacity: 0.6 }}>
              ▶
            </span>
            <span style={{ fontSize: theme.fontSizeSmall }}>
              {t("i18n-next112-timeline.preview.noMediaAt", {
                seconds: new Intl.NumberFormat(i18n.resolvedLanguage ?? i18n.language).format(
                  Math.round(currentTimeMs / 1000)
                )
              })}
            </span>
          </div>
        )}
      </div>
    </div>
  );
});

PreviewSurface.displayName = "PreviewSurface";
