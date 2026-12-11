/** @jsxImportSource @emotion/react */
/**
 * ClipBody
 *
 * The rendered clip: selection ring, header strip, filmstrip / waveform /
 * image fill, animation markers, the two trim handles, lock and status badges,
 * and the "Media offline" badge for a missing in-place file.
 * Pure presentation — every handler comes in as a stable prop from `Clip`, so
 * the `memo` here holds across the parent's store-driven re-renders.
 */

import React, { memo, useCallback, useEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import { css } from "@emotion/react";
import { useColorScheme, useTheme } from "@mui/material/styles";
import type { Theme } from "@mui/material/styles";
import LockOutlinedIcon from "@mui/icons-material/LockOutlined";
import LoopOutlinedIcon from "@mui/icons-material/LoopOutlined";
import TuneOutlinedIcon from "@mui/icons-material/TuneOutlined";

import {
  activeLoopMs,
  applyClipHarmony,
  canClipFade,
  isHarmonyActive,
  loopRepeatOffsets,
  resolveTempo,
  sourceRate
} from "@nodetool-ai/timeline";
import type { TimelineClip, ClipStatus } from "@nodetool-ai/timeline";
import { useTimelineUIStore } from "../../../stores/timeline/TimelineUIStore";
import { CLIP_NAME_BAR_PX, CLIP_TOP_PX } from "./automation/automationLayout";
import { useTimelineLayoutStore } from "../../../stores/timeline/TimelineLayoutStore";
import { useTimelineStore } from "../../../stores/timeline/TimelineStore";
import {
  StatusIndicator,
  BORDER_RADIUS,
  SPACING,
  getSpacingPx,
  MagicGenerationFill,
  FONT_SIZE_MONO,
  FONT_SIZE_SANS,
  FONT_WEIGHT,
  TYPOGRAPHY,
  MOTION,
  Z_INDEX,
  ICON_SIZE
} from "../../ui_primitives";
import { GENERATION_STATUS } from "../../ui_primitives";
import { useClipThumbnails } from "./useClipThumbnails";
import { useModel3DClipThumbnails } from "./useModel3DClipThumbnails";
import { useAudioPeaks } from "./useAudioPeaks";
import { samplePeaksWindow } from "./audioPeaks";
import { clipBorderTint } from "./trackVisuals";
import {
  contrastInkTone,
  regionColors,
  resolveRegionBaseColor,
  trackRegionColor
} from "./regionColors";
import type { RegionColors } from "./regionColors";
import { GroupBracket } from "./GroupBracket";
import { ClipKeyframeDiamonds } from "./ClipKeyframeDiamonds";
import { MidiNotesCanvas } from "./MidiNotesCanvas";
import { PatternRegionCanvas } from "./PatternRegionCanvas";
import {
  canLoopClip,
  ClipLoopHandle,
  ClipLoopMarks,
  MIN_LOOP_HANDLE_CLIP_WIDTH_PX
} from "./ClipLoopHandle";
import { CHORD_STRIP_PX, ChordClipStrip } from "../daw/harmony/ChordClipStrip";
import { followsChordTrack } from "../daw/harmony/chordRows";
import { deriveClipAnimationMarkers } from "./clipAnimationMarkers";
import { deriveClipFadeMarkers } from "./clipFadeGeometry";
import type { ClipFadeHandlers } from "./useClipFade";
import {
  beyondSourceFraction,
  clipSourceWindow,
  selectFilmstripCells
} from "./filmstripCells";
import { useAssetUrl } from "./useAssetUrl";
import { ClipMediaOffline } from "./ClipMediaOffline";
import { openPersistedFold } from "../Inspector/usePersistedFold";
import { isClipDisabled } from "./clipEnabled";

/** A clip switched off with Enable (Shift+E) stays visible, dimmed. */
const DISABLED_CLIP_OPACITY = 0.4;

const TRIM_HANDLE_WIDTH_PX = 8;
/** Hit area for the same grip under a finger; the visible width stays 8px. */
const TOUCH_TRIM_HANDLE_WIDTH_PX = 22;
/** Body width preserved between coarse-pointer trim targets. */
const MIN_TOUCH_CLIP_BODY_WIDTH_PX = 12;
/** Below this the two 8px grips cannot leave the minimum body target, so they
 *  are removed and the clip moves by its body alone. */
const MIN_TRIM_HANDLE_CLIP_WIDTH_PX =
  TRIM_HANDLE_WIDTH_PX * 2 + MIN_TOUCH_CLIP_BODY_WIDTH_PX;
export const MIN_CLIP_WIDTH_PX = 4;
const CLIP_RADIUS_PX = parseFloat(BORDER_RADIUS.md);
/** Width below which we suppress secondary chrome (duration label). */
const COMPACT_THRESHOLD_PX = 96;
/** Below this the transition wedge shows no type label. */
const TRANSITION_LABEL_MIN_PX = 48;
/** openreel uses ~60px per filmstrip cell; matches their visual density. */
const FILMSTRIP_CELL_PX = 60;
/** Below this a clip has no room for a fade handle at each end. */
const MIN_FADE_HANDLE_CLIP_WIDTH_PX = 32;
const FADE_HANDLE_SIZE_PX = 9;

// Status mapping (PRD §5.5), shared with sketch layers
export const CLIP_STATUS_MAP = GENERATION_STATUS satisfies Record<ClipStatus, unknown>;


const clipStyles = (
  theme: Theme,
  selected: boolean,
  interactionLocked: boolean,
  region: RegionColors
) => {
  // Spec 2.1: the name band carries the region color at full strength, the
  // body a tint of it, so the content reads on it.
  const surface = `linear-gradient(180deg, ${region.band} 0, ${region.band} ${CLIP_NAME_BAR_PX}px, ${region.body} ${CLIP_NAME_BAR_PX}px)`;
  const restingBorder = `color-mix(in srgb, ${region.band} 70%, transparent)`;
  return css({
    position: "absolute",
    top: CLIP_TOP_PX,
    bottom: 6,
    borderRadius: CLIP_RADIUS_PX,
    overflow: "hidden",
    backgroundColor: theme.vars.palette.background.paper,
    backgroundImage: surface,
    border: selected
      ? `1.5px solid ${theme.vars.palette.text.primary}`
      : `1px solid ${restingBorder}`,
    boxShadow: selected
      ? `0 0 0 1px ${theme.vars.palette.c_scrim}, 0 4px 12px ${theme.vars.palette.c_scrim_soft}`
      : "none",
    transition: `border-color ${MOTION.fast}, box-shadow ${MOTION.fast}`,
    "&:hover": selected
      ? undefined
      : { borderColor: region.band },
    cursor: interactionLocked ? "not-allowed" : "grab",
    "&:active": {
      cursor: interactionLocked ? "not-allowed" : "grabbing"
    },
    userSelect: "none",
    touchAction: "none",
    minWidth: MIN_CLIP_WIDTH_PX,
    boxSizing: "border-box",
    // The trim grips stay invisible until the pointer is over the clip; the
    // selected state and coarse pointers reveal them in `trimHandleStyles`.
    "&:hover [data-clip-trim-handle]": {
      opacity: 1
    },
    // D68: the region length shows only while the pointer is over the region.
    "&:hover [data-clip-length]": {
      opacity: 1
    },
    // Fade handles follow the same rule, and stay up on a selected clip so
    // the fade being edited keeps its grips while the pointer is elsewhere.
    "&:hover [data-clip-fade-handle], [data-clip-fade-handle]:focus-visible": {
      opacity: 1
    },
    "@media (pointer: coarse)": {
      "[data-clip-fade-handle]": { opacity: 1 }
    }
  });
};

const clipHeaderRowStyles = css({
  position: "absolute",
  top: 0,
  left: 0,
  right: 0,
  height: CLIP_NAME_BAR_PX,
  display: "flex",
  alignItems: "center",
  gap: getSpacingPx(SPACING.sm),
  padding: `0 ${getSpacingPx(SPACING.md)}`,
  pointerEvents: "none",
  zIndex: Z_INDEX.base + 4
});

const clipDotStyles = (accent: string) =>
  css({
    width: 6,
    height: 6,
    borderRadius: BORDER_RADIUS.circle,
    backgroundColor: accent,
    boxShadow: `0 0 0 1px var(--palette-c_scrim)`,
    flexShrink: 0
  });

const clipNameStyles = (theme: Theme, ink: string) =>
  css({
    fontSize: FONT_SIZE_SANS.caption,
    fontWeight: FONT_WEIGHT.medium,
    letterSpacing: "-0.005em",
    color: ink,
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
    pointerEvents: "none",
    lineHeight: 1.2,
    flex: "1 1 auto",
    minWidth: 0
  });

const clipDurationStyles = (ink: string) =>
  css({
    flexShrink: 0,
    fontFamily: TYPOGRAPHY.mono.caption.fontFamily,
    fontSize: FONT_SIZE_MONO.caption,
    fontWeight: FONT_WEIGHT.medium,
    color: ink,
    letterSpacing: "0",
    opacity: 0,
    transition: `opacity ${MOTION.fast}`
  });

const filmstripStyles = css({
  position: "absolute",
  left: 6,
  right: 6,
  top: 20,
  bottom: 6,
  display: "flex",
  gap: getSpacingPx(SPACING.micro), // was 1px
  pointerEvents: "none",
  zIndex: 0,
  borderRadius: BORDER_RADIUS.xs,
  overflow: "hidden"
});

const waveformStyles = css({
  position: "absolute",
  inset: 0,
  pointerEvents: "none",
  zIndex: 0,
  display: "block",
  width: "100%",
  height: "100%"
});

// Generating overlay for clips that are queued or actively generating —
// the shared "magic" wash + shimmer reused from the sketch editor, so a
// generating clip in the timeline reads identically to a generating layer
// on the canvas. Clips to the clip's rounded body.
interface WaveformCanvasProps {
  assetId: string | undefined;
  url: string | undefined;
  inPointMs: number;
  outPointMs: number;
  widthPx: number;
}

/** Draws audio peaks on a canvas, sized to the clip's pixel width. */
const WaveformCanvas: React.FC<WaveformCanvasProps> = ({
  assetId,
  url,
  inPointMs,
  outPointMs,
  widthPx
}) => {
  const theme = useTheme();
  // Canvas 2D ignores a `var(--…)` fillStyle, which is what
  // `theme.vars.palette` holds, so read the active scheme's plain value.
  const { mode, systemMode } = useColorScheme();
  const activeMode = (mode === "system" ? systemMode : mode) ?? "dark";
  const successColor =
    theme.colorSchemes?.[activeMode]?.palette?.success?.main ??
    theme.palette.success.main;
  const { peaks, durationMs } = useAudioPeaks(assetId, url);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  // Coalesce redraws into a single animation frame. During a drag/resize the
  // clip's widthPx changes on every pointermove (~60×/s); without this each
  // change forced a synchronous canvas re-render. We also skip redraws when the
  // width hasn't moved by at least a pixel, so sub-pixel jitter is a no-op.
  const rafIdRef = useRef<number | null>(null);
  const lastDrawnWidthRef = useRef<number>(-1);
  const lastInputsKeyRef = useRef<string>("");

  // Latest draw inputs, read inside the scheduled frame so it never goes stale.
  const drawInputsRef = useRef({
    peaks,
    durationMs,
    inPointMs,
    outPointMs,
    widthPx,
    successColor
  });
  drawInputsRef.current = {
    peaks,
    durationMs,
    inPointMs,
    outPointMs,
    widthPx,
    successColor
  };

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const {
      peaks: pk,
      durationMs: dur,
      inPointMs: inMs,
      outPointMs: outMs,
      widthPx: wPx,
      successColor
    } = drawInputsRef.current;

    const dpr =
      typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
    const cssWidth = Math.max(1, Math.floor(wPx));
    const cssHeight = canvas.clientHeight || 32;
    canvas.width = cssWidth * dpr;
    canvas.height = cssHeight * dpr;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, cssWidth, cssHeight);

    if (!pk || !dur) return;

    // Visible audio window is the intersection of [inPointMs, outPointMs]
    // with the source [0, durationMs]. Anything beyond the source renders
    // as empty space rather than stretching the waveform.
    const visibleInMs = Math.max(0, Math.min(dur, inMs));
    const visibleOutMs = Math.max(visibleInMs, Math.min(dur, outMs));
    const clipSpanMs = Math.max(1, outMs - inMs);
    const visibleSpanMs = visibleOutMs - visibleInMs;
    const visibleWidthPx = cssWidth * (visibleSpanMs / clipSpanMs);

    const barCount = Math.max(1, Math.floor(visibleWidthPx / 2));
    const slice = samplePeaksWindow(
      pk,
      dur,
      visibleInMs,
      visibleOutMs,
      barCount
    );
    const mid = cssHeight / 2;
    ctx.fillStyle = successColor;
    for (let i = 0; i < slice.length; i += 1) {
      const amp = slice[i];
      const h = Math.max(1, amp * (cssHeight - 2));
      const x = (i / slice.length) * visibleWidthPx;
      const w = Math.max(1, visibleWidthPx / slice.length - 0.5);
      ctx.fillRect(x, mid - h / 2, w, h);
    }
  }, []);

  useEffect(() => {
    // Decide whether anything beyond a sub-pixel width change actually
    // happened. Width changes during a drag are gated to whole pixels (the
    // canvas can't show finer detail); other inputs force a redraw.
    const inputsKey = `${durationMs}|${inPointMs}|${outPointMs}|${url || ""}|${successColor}`;
    const otherInputsChanged = inputsKey !== lastInputsKeyRef.current;
    const widthChanged =
      Math.abs(Math.floor(widthPx) - lastDrawnWidthRef.current) >= 1;
    if (!otherInputsChanged && !widthChanged) return;

    if (rafIdRef.current !== null) return;
    rafIdRef.current = requestAnimationFrame(() => {
      rafIdRef.current = null;
      lastDrawnWidthRef.current = Math.floor(widthPx);
      lastInputsKeyRef.current = inputsKey;
      draw();
    });
    return () => {
      if (rafIdRef.current !== null) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
    };
  }, [peaks, durationMs, inPointMs, outPointMs, widthPx, url, successColor, draw]);

  return <canvas ref={canvasRef} css={waveformStyles} aria-hidden />;
};
WaveformCanvas.displayName = "WaveformCanvas";

// Static (no per-URL variant): backgroundImage is set via inline `style`
// instead, so a distinct thumbnail data URL per cell doesn't make emotion
// hash a multi-KB string and insert a permanent CSSOM rule per render.
const filmstripCellStyles = css({
  flex: 1,
  height: "100%",
  backgroundSize: "cover",
  backgroundPosition: "center",
  opacity: 0.78
});

// The part of the clip that runs past the end of its source: no frame exists
// there, so the filmstrip shows stripes instead of repeating the last one.
const beyondSourceStyles = css({
  position: "absolute",
  top: 0,
  bottom: 0,
  right: 0,
  pointerEvents: "none",
  backgroundImage:
    "repeating-linear-gradient(135deg, var(--palette-c_overlay_strong) 0 3px, transparent 3px 8px)"
});

// Fade ramps: an SVG in unit space stretched over the fade's pixel span. The
// shaded triangle is the part of the signal the fade removes; the ramp line
// keeps a 1px stroke under the non-uniform scale.
const fadeOverlayStyles = css({
  position: "absolute",
  top: 0,
  bottom: 0,
  height: "100%",
  pointerEvents: "none",
  zIndex: Z_INDEX.base + 1,
  display: "block",
  overflow: "visible"
});

const transitionWedgeStyles = (theme: Theme, tint: string, accent: string) =>
  css({
    position: "absolute",
    top: 0,
    bottom: 0,
    left: 0,
    pointerEvents: "none",
    zIndex: Z_INDEX.base + 1,
    boxSizing: "border-box",
    borderRight: `1px solid ${accent}`,
    backgroundImage: `repeating-linear-gradient(135deg, ${tint} 0 2px, transparent 2px 6px)`,
    "& > span": {
      position: "absolute",
      left: getSpacingPx(SPACING.sm),
      bottom: getSpacingPx(SPACING.xs),
      fontFamily: TYPOGRAPHY.mono.caption.fontFamily,
      fontSize: FONT_SIZE_MONO.caption,
      fontWeight: FONT_WEIGHT.medium,
      lineHeight: 1,
      color: theme.vars.palette.text.secondary,
      textShadow: `0 1px 2px ${theme.vars.palette.c_scrim}`,
      whiteSpace: "nowrap"
    }
  });


/**
 * The grip that sets a fade's length: a small dot riding the top edge of the
 * clip body, under the name bar, at the point the ramp reaches full volume,
 * as Final Cut draws it. With no fade it rests on the body's corner, so
 * dragging inward is how a fade is made. Below the bar it never covers the name.
 */
const fadeHandleStyles = (theme: Theme, interactionLocked: boolean) =>
  css({
    position: "absolute",
    top: CLIP_NAME_BAR_PX,
    width: FADE_HANDLE_SIZE_PX,
    height: FADE_HANDLE_SIZE_PX,
    marginLeft: -FADE_HANDLE_SIZE_PX / 2,
    padding: 0,
    border: `1px solid ${theme.vars.palette.background.paper}`,
    borderRadius: BORDER_RADIUS.circle,
    background: theme.vars.palette.text.primary,
    cursor: interactionLocked ? "not-allowed" : "ew-resize",
    opacity: 0,
    transition: `opacity ${MOTION.fast}`,
    pointerEvents: "auto",
    zIndex: Z_INDEX.base + 3,
    // A fingertip needs more than 9px of target; widen the hit area without
    // widening the dot.
    "&::after": {
      content: '""',
      position: "absolute",
      inset: -6
    },
    "&:hover, &:focus-visible": {
      background: theme.vars.palette.primary.main
    }
  });

/** The draggable right edge of the transition wedge. */
const transitionHandleStyles = css({
  position: "absolute",
  top: 0,
  bottom: 0,
  right: -3,
  width: TRIM_HANDLE_WIDTH_PX,
  cursor: "ew-resize",
  pointerEvents: "auto",
  zIndex: Z_INDEX.base + 3
});

/** Applied to both grips when the clip is too narrow to host them. */
const HIDDEN_TRIM_HANDLE_STYLE: React.CSSProperties = {
  display: "none",
  pointerEvents: "none"
};

export const clipTrimHandleMetrics = (
  clipWidthPx: number
): { visible: boolean; touchHitWidthPx: number } => ({
  visible: clipWidthPx >= MIN_TRIM_HANDLE_CLIP_WIDTH_PX,
  touchHitWidthPx: Math.max(
    TRIM_HANDLE_WIDTH_PX,
    Math.min(
      TOUCH_TRIM_HANDLE_WIDTH_PX,
      (clipWidthPx - MIN_TOUCH_CLIP_BODY_WIDTH_PX) / 2
    )
  )
});

const trimHandleStyles = (
  theme: Theme,
  edge: "start" | "end",
  interactionLocked: boolean,
  selected: boolean,
  editSelected: boolean,
  touchHitWidthPx: number
) =>
  css({
    position: "absolute",
    top: 0,
    bottom: 0,
    width: TRIM_HANDLE_WIDTH_PX,
    [edge === "start" ? "left" : "right"]: 0,
    cursor: interactionLocked ? "not-allowed" : "ew-resize",
    backgroundColor: editSelected
      ? theme.vars.palette.primary.main
      : "var(--palette-c_overlay_strong)",
    // Hidden until the clip is hovered (root selector), selected, picked as
    // the edit point, or under a finger, where there is no hover to reveal it.
    opacity: selected || editSelected ? 1 : 0,
    transition: `opacity ${MOTION.fast}, background-color ${MOTION.fast}`,
    "&:hover": {
      backgroundColor: interactionLocked
        ? undefined
        : `rgba(${theme.vars.palette.primary.mainChannel} / 0.5)`
    },
    zIndex: Z_INDEX.base + 2,
    // A fingertip covers far more than 8px. Widen the hit area on touch
    // without widening the visible grip, via a transparent inset overlay —
    // otherwise trimming a clip on a phone means repeatedly missing the
    // handle and dragging the clip instead.
    "@media (pointer: coarse)": {
      opacity: 1,
      "&::after": {
        content: '""',
        position: "absolute",
        top: 0,
        bottom: 0,
        [edge === "start" ? "left" : "right"]: 0,
        width: touchHitWidthPx
      }
    }
  });

const statusBadgeStyles = css({
  position: "absolute",
  bottom: 4,
  right: 6,
  zIndex: Z_INDEX.base + 3,
  pointerEvents: "none"
});

const lockIconStyles = css({
  position: "absolute",
  bottom: 4,
  left: 8,
  zIndex: Z_INDEX.base + 3,
  pointerEvents: "none",
  opacity: 0.85,
  fontSize: 12,
  display: "flex",
  alignItems: "center"
});

const animationZoneStyles = (theme: Theme, edge: "in" | "out") =>
  css({
    position: "absolute",
    top: 0,
    bottom: 0,
    padding: 0,
    border: 0,
    cursor: "pointer",
    zIndex: Z_INDEX.base + 1,
    backgroundColor:
      edge === "in"
        ? `rgba(${theme.vars.palette.primary.mainChannel} / 0.2)`
        : `rgba(${theme.vars.palette.secondary.mainChannel} / 0.2)`,
    clipPath:
      edge === "in"
        ? "polygon(0 0, 100% 0, 75% 100%, 0 100%)"
        : "polygon(0 0, 100% 0, 100% 100%, 25% 100%)"
  });

const animationLoopIconStyles = (theme: Theme) =>
  css({
    position: "absolute",
    left: "50%",
    bottom: 4,
    transform: "translateX(-50%)",
    color: theme.vars.palette.text.secondary,
    padding: 0,
    border: 0,
    background: "none",
    cursor: "pointer",
    zIndex: Z_INDEX.base + 2,
    display: "inline-flex",
    opacity: 0.85,
    "& svg": { fontSize: 12 }
  });

export interface ClipBodyProps {
  clip: TimelineClip;
  leftPx: number;
  widthPx: number;
  msPerPx: number;
  isSelected: boolean;
  derivedStatus: ClipStatus;
  statusInfo: (typeof CLIP_STATUS_MAP)[ClipStatus];
  handleDragPointerDown: (e: React.PointerEvent<HTMLDivElement>) => void;
  handleClick: (e: React.MouseEvent<HTMLDivElement>) => void;
  /** Opens the clip editor for a midi clip; a no-op for every other type. */
  handleDoubleClick: (e: React.MouseEvent<HTMLDivElement>) => void;
  handleKeyDown: (e: React.KeyboardEvent<HTMLDivElement>) => void;
  handleContextMenu: (e: React.MouseEvent<HTMLDivElement>) => void;
  rootRef?: (element: HTMLDivElement | null) => void;
  handleTrimStartPointerDown: (e: React.PointerEvent<HTMLDivElement>) => void;
  handleTrimStartPointerMove: (e: React.PointerEvent<HTMLDivElement>) => void;
  handleTrimEndPointerDown: (e: React.PointerEvent<HTMLDivElement>) => void;
  handleTrimEndPointerMove: (e: React.PointerEvent<HTMLDivElement>) => void;
  handleTrimPointerEnd: () => void;
  /** Pointer for the active tool over the clip body (razor, slip, …). */
  bodyCursor: React.CSSProperties["cursor"];
  /** The edge picked as the edit point (E, Ctrl+Shift+arrows), if this clip's. */
  selectedEdge: "start" | "end" | null;
  handleTransitionPointerDown: (e: React.PointerEvent<HTMLDivElement>) => void;
  handleTransitionPointerMove: (e: React.PointerEvent<HTMLDivElement>) => void;
  handleTransitionPointerEnd: () => void;
  /** Fade-handle drag and shape-menu handlers; absent hides the handles. */
  fade?: ClipFadeHandlers;
  /** Clip-relative times of hand-set keyframes, drawn as diamonds. */
  keyframeTimesMs: readonly number[];
  onKeyframeClick: (clipRelativeMs: number) => void;
  /** Retime every keyframe at `fromMs` to `toMs` (clip-relative). */
  onKeyframeMove: (fromMs: number, toMs: number) => void;
  /** clip.locked OR the clip's track is locked: drives the not-allowed cursor.
   *  The lock badge below stays tied to clip.locked alone. */
  interactionLocked: boolean;
  /** The clip's track position: picks the default region color. */
  trackIndex: number;
}

export const ClipBody: React.FC<ClipBodyProps> = memo(
  ({
    clip,
    leftPx,
    widthPx,
    msPerPx,
    isSelected,
    derivedStatus,
    statusInfo,
    handleDragPointerDown,
    handleClick,
    handleDoubleClick,
    handleKeyDown,
    handleContextMenu,
    rootRef,
    handleTrimStartPointerDown,
    handleTrimStartPointerMove,
    handleTrimEndPointerDown,
    handleTrimEndPointerMove,
    handleTrimPointerEnd,
    bodyCursor,
    selectedEdge,
    handleTransitionPointerDown,
    handleTransitionPointerMove,
    handleTransitionPointerEnd,
    fade,
    keyframeTimesMs,
    onKeyframeClick,
    onKeyframeMove,
    interactionLocked,
    trackIndex
  }) => {
    const theme = useTheme();
    const { mode: schemeMode, systemMode: schemeSystemMode } = useColorScheme();
    const activeScheme =
      (schemeMode === "system" ? schemeSystemMode : schemeMode) ?? "dark";
    const { t } = useTranslation();
    const clipId = clip.id;

    // Only video clips need a URL for thumbnail extraction; image clips use a
    // single backgroundImage and audio clips a waveform.
    const videoUrl = useAssetUrl(
      clip.mediaType === "video" || clip.mediaType === "overlay"
        ? clip.currentAssetId
        : undefined
    );
    const imageUrl = useAssetUrl(
      clip.mediaType === "image" ? clip.currentAssetId : undefined
    );
    const audioUrl = useAssetUrl(
      clip.mediaType === "audio" ? clip.currentAssetId : undefined
    );
    // A note's ticks only become a position once read against the tempo, so
    // the note bars need it. A primitive selector, so a document edit that
    // leaves the tempo alone does not re-render every clip.
    const bpm = useTimelineStore((s) => resolveTempo(s).bpm);
    const gridOffsetMs = useTimelineStore((s) => resolveTempo(s).offsetMs);
    const beatsPerBar = useTimelineStore(
      (s) => resolveTempo(s).timeSignature?.beatsPerBar ?? 4
    );
    const musicMode = useTimelineLayoutStore((s) => s.dawMode);
    // A region that follows harmony (an arp, a chord voicing) shows the notes
    // it plays, not its empty source. Other clips do not read the tracks.
    const harmonyActive =
      clip.mediaType === "midi" && !clip.pattern && isHarmonyActive(clip.harmony);
    const harmonyTracks = useTimelineStore((s) => (harmonyActive ? s.tracks : null));
    const harmonyTempo = useTimelineStore((s) => (harmonyActive ? s.tempo : undefined));
    const playedNotes = useMemo(
      () =>
        harmonyActive && harmonyTracks
          ? applyClipHarmony(clip, { tracks: harmonyTracks, tempo: harmonyTempo }).notes
          : clip.notes,
      [harmonyActive, harmonyTracks, harmonyTempo, clip]
    );
    const chordStripShown = musicMode && clip.mediaType === "midi" && followsChordTrack(clip.harmony);

    const videoThumbnails = useClipThumbnails(videoUrl);
    // A 3D clip has no video to seek: its strip is rendered from the glTF, at
    // the same source times a video clip's cells are picked at.
    const sequenceWidth = useTimelineStore((s) => s.width);
    const sequenceHeight = useTimelineStore((s) => s.height);
    const model3dThumbnails = useModel3DClipThumbnails(
      clip,
      sequenceWidth,
      sequenceHeight
    );
    const thumbnails = videoThumbnails ?? model3dThumbnails;
    const cellCount = Math.max(1, Math.floor(widthPx / FILMSTRIP_CELL_PX));
    const { inPointMs, outPointMs } = clipSourceWindow(clip);

    const filmstripCells = useMemo(() => {
      if (!thumbnails || thumbnails.length === 0) return null;
      return selectFilmstripCells(thumbnails, cellCount, inPointMs, outPointMs);
    }, [thumbnails, cellCount, inPointMs, outPointMs]);

    // Stripe the tail that runs past the source, once it is at least a cell
    // wide. The source length is estimated from the sample spacing, so a
    // sub-cell overflow is within that estimate's error and stays unmarked.
    // A 3D clip is exempt: its samples are spread over the clip's own window,
    // so they say nothing about where the glTF's animation ends.
    const beyondSourceWidthPct = useMemo(() => {
      if (!videoThumbnails || videoThumbnails.length === 0) return 0;
      const fraction = beyondSourceFraction(
        videoThumbnails,
        inPointMs,
        outPointMs
      );
      return fraction * widthPx >= FILMSTRIP_CELL_PX ? fraction * 100 : 0;
    }, [videoThumbnails, inPointMs, outPointMs, widthPx]);

    const accent = (() => {
      switch (clip.mediaType) {
        case "audio":
          return theme.vars.palette.success.main;
        case "overlay":
        case "text":
        case "shape":
        case "group":
          return theme.vars.palette.secondary.main;
        case "midi":
          return theme.vars.palette.primary.main;
        // Distinct from every other kind: it draws nothing of its own, it
        // treats what is under it.
        case "adjustment":
          return theme.vars.palette.warning.main;
        case "image":
        case "video":
        default:
          return theme.vars.palette.info.main;
      }
    })();

    // An adjustment clip has no name-worthy content of its own — its label is
    // the effect chain it applies, e.g. "Adjustment · color, blur". A text
    // clip shows its words: every new one is named "Text", so after typing a
    // title the lane still said "Text" (study 16).
    const textContent = clip.mediaType === "text" ? clip.textStyle?.text.trim() : "";
    const displayName =
      clip.mediaType === "adjustment" && clip.effects && clip.effects.length > 0
        ? `${clip.name} · ${clip.effects.map((effect) => effect.type).join(", ")}`
        : textContent || clip.name;

    const showDuration = widthPx >= COMPACT_THRESHOLD_PX;
    // Spec 2.1: bars and beats in music mode, seconds in video mode.
    const durationLabel = musicMode
      ? formatBarsBeats(clip.durationMs, bpm, beatsPerBar)
      : formatClipDuration(clip.durationMs);
    const animationMarkers = deriveClipAnimationMarkers(
      clip.animations,
      msPerPx,
      widthPx
    );
    const fadeMarkers = deriveClipFadeMarkers(clip, msPerPx, widthPx);
    const showFades = canClipFade(clip.mediaType);
    const showFadeHandles =
      showFades && !!fade && widthPx >= MIN_FADE_HANDLE_CLIP_WIDTH_PX;
    // Each grip rides the point its ramp reaches full volume, kept far enough
    // from the corner that the dot is not half-clipped by the clip's edge.
    const fadeHandlePositions = (
      [
        { edge: "in" as const, lengthMs: clip.fadeInMs ?? 0 },
        { edge: "out" as const, lengthMs: clip.fadeOutMs ?? 0 }
      ]
    ).map(({ edge, lengthMs }) => {
      const offsetPx = Math.min(lengthMs / msPerPx, widthPx);
      const x = edge === "in" ? offsetPx : widthPx - offsetPx;
      const inset = FADE_HANDLE_SIZE_PX / 2;
      return {
        edge,
        lengthMs,
        leftPx: Math.min(Math.max(x, inset), widthPx - inset)
      };
    });
    const trimMetrics = clipTrimHandleMetrics(widthPx);
    const trimHandleStyle =
      !trimMetrics.visible
        ? HIDDEN_TRIM_HANDLE_STYLE
        : undefined;
    const handleAnimationMarkerClick = (event: React.MouseEvent) => {
      event.stopPropagation();
      const ui = useTimelineUIStore.getState();
      ui.selectClip(clipId);
      openPersistedFold("animate");
      // Animate is in the Motion panel.
      ui.setPanelTab("motion");
    };

    const disabled = isClipDisabled(clip);
    const positionStyle = useMemo(
      () => ({
        left: leftPx,
        width: widthPx,
        cursor: bodyCursor,
        // A disabled clip reads as switched off, as Premiere dims it.
        opacity: disabled ? DISABLED_CLIP_OPACITY : undefined
      }),
      [leftPx, widthPx, bodyCursor, disabled]
    );

    const imageStyle = useMemo(
      () =>
        imageUrl
          ? {
              backgroundImage: `url(${imageUrl})`,
              backgroundSize: "cover" as const,
              backgroundPosition: "center" as const,
              opacity: 0.78
            }
          : undefined,
      [imageUrl]
    );

    // Drag, trim, zoom and pan each change leftPx/widthPx, re-rendering this
    // body once per frame per clip. Only the coarse-pointer trim hit width
    // reads geometry.
    const mediaType = clip.mediaType;
    const labelColor = clip.labelColor;
    const region = useMemo(() => {
      const scheme = theme.colorSchemes?.[activeScheme]?.palette;
      const fallback = trackRegionColor(theme, activeScheme, trackIndex);
      const base = resolveRegionBaseColor(labelColor, fallback);
      return regionColors(
        base,
        activeScheme,
        scheme?.background?.paper ?? theme.palette.background.paper,
        scheme?.common ?? theme.palette.common
      );
    }, [theme, activeScheme, labelColor, trackIndex]);
    const bandInk = useMemo(() => {
      const tone = contrastInkTone(region.band);
      if (tone === "light") {
        return theme.vars.palette.common.white;
      }
      if (tone === "dark") {
        return theme.vars.palette.common.black;
      }
      return theme.vars.palette.text.primary;
    }, [theme, region.band]);
    const rootCss = useMemo(
      () => clipStyles(theme, isSelected, interactionLocked, region),
      [theme, isSelected, interactionLocked, region]
    );
    const inZoneCss = useMemo(
      () => animationZoneStyles(theme, "in"),
      [theme]
    );
    const outZoneCss = useMemo(
      () => animationZoneStyles(theme, "out"),
      [theme]
    );
    const loopIconCss = useMemo(
      () => animationLoopIconStyles(theme),
      [theme]
    );
    const dotCss = useMemo(
      () => clipDotStyles(accent),
      [accent]
    );
    const nameCss = useMemo(() => clipNameStyles(theme, bandInk), [theme, bandInk]);
    const durationCss = useMemo(() => clipDurationStyles(bandInk), [bandInk]);
    const trimStartCss = useMemo(
      () =>
        trimHandleStyles(
          theme,
          "start",
          interactionLocked,
          isSelected,
          selectedEdge === "start",
          trimMetrics.touchHitWidthPx
        ),
      [theme, interactionLocked, isSelected, selectedEdge, trimMetrics.touchHitWidthPx]
    );
    const trimEndCss = useMemo(
      () =>
        trimHandleStyles(
          theme,
          "end",
          interactionLocked,
          isSelected,
          selectedEdge === "end",
          trimMetrics.touchHitWidthPx
        ),
      [theme, interactionLocked, isSelected, selectedEdge, trimMetrics.touchHitWidthPx]
    );
    const transitionCss = useMemo(
      () =>
        transitionWedgeStyles(
          theme,
          clipBorderTint(theme, mediaType),
          accent
        ),
      [theme, mediaType, accent]
    );
    const fadeColor = theme.vars.palette.text.primary;
    const fadeHandleCss = useMemo(
      () => fadeHandleStyles(theme, interactionLocked),
      [theme, interactionLocked]
    );

    return (
      <div
        ref={rootRef}
        css={rootCss}
        style={positionStyle}
        onPointerDown={handleDragPointerDown}
        onClick={handleClick}
        onDoubleClick={handleDoubleClick}
        onKeyDown={handleKeyDown}
        onContextMenu={handleContextMenu}
        data-testid={`clip-${clipId}`}
        data-timeline-clip-id={clipId}
        data-focus-id={`timeline-clip-${clipId}`}
        aria-selected={isSelected}
        role="option"
        tabIndex={0}
        aria-label={t("i18n-next73.clip.label", { name: clip.name || t("i18n-next73.clip.fallbackName", { id: clip.id }), disabled: disabled ? ` ${t("i18n-next73.clip.disabled")}` : "" })}
        title={displayName || undefined}
      >
        {filmstripCells && (
          <div css={filmstripStyles}>
            {filmstripCells.map((cell, i) => (
              <div
                key={i}
                css={filmstripCellStyles}
                style={{ backgroundImage: `url(${cell.url})` }}
              />
            ))}
            {beyondSourceWidthPct > 0 && (
              <div
                css={beyondSourceStyles}
                style={{ width: `${beyondSourceWidthPct}%` }}
                aria-hidden
                data-testid={`clip-beyond-source-${clipId}`}
              />
            )}
          </div>
        )}

        {showFades && fadeMarkers.fadeIn && (
          <svg
            css={fadeOverlayStyles}
            style={{ left: 0, width: fadeMarkers.fadeIn.widthPx }}
            viewBox="0 0 1 1"
            preserveAspectRatio="none"
            aria-hidden
            data-testid={`clip-fade-in-${clipId}`}
            data-fade-shape={fadeMarkers.fadeIn.shape}
          >
            <path
              d={fadeMarkers.fadeIn.fillPath}
              fill={fadeColor}
              fillOpacity="0.25"
            />
            <path
              d={fadeMarkers.fadeIn.rampPath}
              fill="none"
              stroke={fadeColor}
              strokeWidth="1"
              vectorEffect="non-scaling-stroke"
            />
          </svg>
        )}

        {showFades && fadeMarkers.fadeOut && (
          <svg
            css={fadeOverlayStyles}
            style={{ right: 0, width: fadeMarkers.fadeOut.widthPx }}
            viewBox="0 0 1 1"
            preserveAspectRatio="none"
            aria-hidden
            data-testid={`clip-fade-out-${clipId}`}
            data-fade-shape={fadeMarkers.fadeOut.shape}
          >
            <path
              d={fadeMarkers.fadeOut.fillPath}
              fill={fadeColor}
              fillOpacity="0.25"
            />
            <path
              d={fadeMarkers.fadeOut.rampPath}
              fill="none"
              stroke={fadeColor}
              strokeWidth="1"
              vectorEffect="non-scaling-stroke"
            />
          </svg>
        )}

        {showFadeHandles &&
          fadeHandlePositions.map(({ edge, leftPx: handleLeftPx, lengthMs }) => (
            <button
              key={edge}
              type="button"
              css={fadeHandleCss}
              style={{ left: handleLeftPx }}
              data-clip-fade-handle
              data-testid={`clip-fade-handle-${edge}-${clipId}`}
              aria-label={t(edge === "in" ? "i18n-next73.clip.fadeIn" : "i18n-next73.clip.fadeOut", { seconds: (lengthMs / 1000).toFixed(2) })}
              onPointerDown={(e) => fade?.onFadePointerDown(edge, e)}
              onPointerMove={fade?.onFadePointerMove}
              onPointerUp={fade?.onFadePointerEnd}
              onPointerCancel={fade?.onFadePointerEnd}
              onContextMenu={(e) => fade?.onFadeContextMenu(edge, e)}
              onKeyDown={(e) => fade?.onFadeKeyDown(edge, e)}
              onClick={(e) => e.stopPropagation()}
              onDoubleClick={(e) => e.stopPropagation()}
            />
          ))}

        {fadeMarkers.transitionIn && (
          <div
            css={transitionCss}
            style={{ width: fadeMarkers.transitionIn.widthPx }}
            data-testid={`clip-transition-in-${clipId}`}
          >
            {fadeMarkers.transitionIn.widthPx >= TRANSITION_LABEL_MIN_PX && (
              <span aria-hidden>{fadeMarkers.transitionIn.type}</span>
            )}
            <div
              css={transitionHandleStyles}
              onPointerDown={handleTransitionPointerDown}
              onPointerMove={handleTransitionPointerMove}
              onPointerUp={handleTransitionPointerEnd}
              onPointerCancel={handleTransitionPointerEnd}
              aria-label={t("i18n-next73.clip.transitionLength")}
              data-testid={`clip-transition-handle-${clipId}`}
            />
          </div>
        )}

        {imageUrl && <div css={filmstripStyles} style={imageStyle} />}

        <ClipKeyframeDiamonds
          clipId={clipId}
          durationMs={clip.durationMs}
          msPerPx={msPerPx}
          timesMs={keyframeTimesMs}
          locked={interactionLocked}
          formatTime={formatClipDuration}
          onSeek={onKeyframeClick}
          onMove={onKeyframeMove}
        />

        {clip.mediaType === "group" && (
          <GroupBracket
            clipId={clipId}
            startMs={clip.startMs}
            durationMs={clip.durationMs}
            widthPx={widthPx}
          />
        )}

        {clip.mediaType === "audio" && activeLoopMs(clip) === undefined && (
          <WaveformCanvas
            assetId={clip.currentAssetId}
            url={audioUrl}
            inPointMs={clip.inPointMs ?? 0}
            outPointMs={(clip.inPointMs ?? 0) + clip.durationMs}
            widthPx={widthPx}
          />
        )}

        {clip.mediaType === "audio" && activeLoopMs(clip) !== undefined && (
          // A looped clip draws its window once per repeat; the last repeat
          // may be partial.
          <>
            {loopRepeatOffsets(clip, activeLoopMs(clip)!).map((offset) => {
              const repeatMs = Math.min(
                activeLoopMs(clip)!,
                clip.durationMs - offset
              );
              return (
                <div
                  key={offset}
                  style={{
                    position: "absolute",
                    top: 0,
                    bottom: 0,
                    left: offset / msPerPx,
                    width: repeatMs / msPerPx,
                    overflow: "hidden"
                  }}
                >
                  <WaveformCanvas
                    assetId={clip.currentAssetId}
                    url={audioUrl}
                    inPointMs={clip.inPointMs ?? 0}
                    outPointMs={(clip.inPointMs ?? 0) + repeatMs * sourceRate(clip)}
                    widthPx={repeatMs / msPerPx}
                  />
                </div>
              );
            })}
          </>
        )}

        {clip.mediaType === "midi" && clip.pattern && (
          <PatternRegionCanvas
            pattern={clip.pattern}
            durationMs={clip.durationMs}
            inPointMs={clip.inPointMs ?? 0}
            loopLengthMs={clip.loopLengthMs}
            patternPhaseTicks={clip.patternPhaseTicks}
            bpm={bpm}
            widthPx={widthPx}
            color={region.content}
          />
        )}
        {clip.mediaType === "midi" && !clip.pattern && (
          <MidiNotesCanvas
            notes={playedNotes}
            controllers={clip.controllers}
            inPointMs={clip.inPointMs ?? 0}
            durationMs={clip.durationMs}
            loopLengthMs={clip.loopLengthMs}
            transpose={clip.transpose}
            velocityOffset={clip.velocityOffset}
            quantize={clip.quantize}
            startMs={clip.startMs}
            gridOffsetMs={gridOffsetMs}
            bpm={bpm}
            widthPx={widthPx}
            color={region.content}
            bottomInsetPx={chordStripShown ? CHORD_STRIP_PX : 0}
          />
        )}

        {canLoopClip(clip) && <ClipLoopMarks clip={clip} msPerPx={msPerPx} />}

        {clip.mediaType === "midi" && <ChordClipStrip clip={clip} />}

        {animationMarkers.inZone && (
          <button
            type="button"
            css={inZoneCss}
            style={{
              left: animationMarkers.inZone.offsetPx,
              width: animationMarkers.inZone.widthPx
            }}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={handleAnimationMarkerClick}
            aria-label={t("i18n-next73.clip.openEntranceAnimation")}
          />
        )}

        {animationMarkers.outZone && (
          <button
            type="button"
            css={outZoneCss}
            style={{
              right: animationMarkers.outZone.offsetPx,
              width: animationMarkers.outZone.widthPx
            }}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={handleAnimationMarkerClick}
            aria-label={t("i18n-next73.clip.openExitAnimation")}
          />
        )}

        {animationMarkers.hasLoopOrEmphasis && (
          <button
            type="button"
            css={loopIconCss}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={handleAnimationMarkerClick}
            aria-label={t("i18n-next73.clip.openLoopAnimation")}
          >
            <LoopOutlinedIcon />
          </button>
        )}

        {/* Header strip: type dot · [icon] · name · duration */}
        <div css={clipHeaderRowStyles}>
          {/* Spec 2.1: the dot before the name marks a muted region only. */}
          {disabled && <span css={dotCss} aria-hidden />}
          {clip.mediaType === "adjustment" && (
            <TuneOutlinedIcon
              sx={{ fontSize: ICON_SIZE.xs, flexShrink: 0, color: accent }}
              aria-hidden
            />
          )}
          <span css={nameCss}>{displayName}</span>
          {showDuration && (
            <span css={durationCss} data-clip-length>{durationLabel}</span>
          )}
        </div>

        <div
          css={trimStartCss}
          style={trimHandleStyle}
          data-clip-trim-handle
          onPointerDown={handleTrimStartPointerDown}
          onPointerMove={handleTrimStartPointerMove}
          onPointerUp={handleTrimPointerEnd}
          onPointerCancel={handleTrimPointerEnd}
          aria-label={t("i18n-next73.clip.trimStart")}
          data-testid={`clip-trim-start-${clipId}`}
        />

        <div
          css={trimEndCss}
          style={trimHandleStyle}
          data-clip-trim-handle
          onPointerDown={handleTrimEndPointerDown}
          onPointerMove={handleTrimEndPointerMove}
          onPointerUp={handleTrimPointerEnd}
          onPointerCancel={handleTrimPointerEnd}
          aria-label={t("i18n-next73.clip.trimEnd")}
          data-testid={`clip-trim-end-${clipId}`}
          data-focus-id={`timeline-trim-end-${clipId}`}
        />

        {canLoopClip(clip) &&
          widthPx >= MIN_LOOP_HANDLE_CLIP_WIDTH_PX && (
            <ClipLoopHandle
              clip={clip}
              msPerPx={msPerPx}
              interactionLocked={interactionLocked}
            />
          )}

        {(clip.mediaType === "video" ||
          clip.mediaType === "overlay" ||
          clip.mediaType === "image" ||
          clip.mediaType === "audio") && (
          <ClipMediaOffline assetId={clip.currentAssetId} />
        )}

        {clip.locked && (
          <div css={lockIconStyles}>
            <LockOutlinedIcon sx={{ fontSize: ICON_SIZE.xs }} aria-label={t("i18n-next73.clip.locked")} />
          </div>
        )}

        {(derivedStatus === "queued" || derivedStatus === "generating") && (
          <MagicGenerationFill
            borderRadius={CLIP_RADIUS_PX}
            zIndex={Z_INDEX.base + 3}
            data-testid={`clip-generating-${clipId}`}
          />
        )}

        {/* The badge surfaces lifecycle state for generated clips. Once a
         *  clip has settled into "generated" it doesn't need a permanent green
         *  dot, and imported clips have no lifecycle at all — so we render
         *  only while something interesting is happening. */}
        {clip.sourceType === "generated" &&
          derivedStatus !== "draft" &&
          derivedStatus !== "generated" && (
            <div css={statusBadgeStyles}>
              <StatusIndicator
                status={statusInfo.status}
                pulse={statusInfo.pulse}
                tooltip={statusInfo.label}
                size="small"
              />
            </div>
          )}

      </div>
    );
  }
);
ClipBody.displayName = "ClipBody";

/** "4.6s" for sub-minute, "1:23" for ≥1 min. Shown when clip width ≥ compact threshold. */
function formatClipDuration(durationMs: number): string {
  if (durationMs < 60_000) {
    const sec = durationMs / 1000;
    return sec < 10 ? `${sec.toFixed(1)}s` : `${Math.round(sec)}s`;
  }
  const totalSec = Math.round(durationMs / 1000);
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

/** Region length as bars and beats, e.g. "4.0" or "2.3" (quarter-note beats). */
export function formatBarsBeats(durationMs: number, bpm: number, beatsPerBar: number): string {
  const beats = Math.round((durationMs * bpm) / 60_000);
  const perBar = Math.max(1, beatsPerBar);
  return `${Math.floor(beats / perBar)}.${beats % perBar}`;
}
