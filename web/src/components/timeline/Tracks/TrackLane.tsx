/** @jsxImportSource @emotion/react */
/**
 * TrackLane
 *
 * Horizontal strip for a single track. Renders nearby clips as
 * absolute-positioned children:
 *   left  = clip.startMs / msPerPx
 *   width = clip.durationMs / msPerPx
 *
 * Supports:
 *   - Click on empty space → clear selection
 *   - Rubber-band selection (pointer drag on empty space), which extends
 *     across every lane the band covers, not just this one
 *   - Drop target for clips dragged from other tracks
 *   - Drop target for assets dragged from AssetExplorer (NOD-304)
 */

import React, {
  memo,
  useCallback,
  useMemo,
  useRef,
  useState,
  useEffect
} from "react";
import { useTranslation } from "react-i18next";
import { css } from "@emotion/react";
import { useTheme } from "@mui/material/styles";
import type { Theme } from "@mui/material/styles";

import AddIcon from "@mui/icons-material/AddOutlined";
import CompressOutlinedIcon from "@mui/icons-material/CompressOutlined";
import { findGap } from "@nodetool-ai/timeline";
import TitleIcon from "@mui/icons-material/Title";
import CategoryOutlinedIcon from "@mui/icons-material/CategoryOutlined";

import {
  clipFitsTrack,
  makeClip,
  DEFAULT_TEXT_CLIP_COLOR,
  DEFAULT_TEXT_CLIP_DURATION_MS,
  DEFAULT_TEXT_CLIP_FONT_SIZE_PX,
  type TimelineTrack
} from "@nodetool-ai/timeline";
import {
  useTimelineStore,
  useTimelineStoreApi
} from "../../../stores/timeline/TimelineStore";
import {
  clipIdsByTrack,
  visibleClipIdsByTrack
} from "../../../stores/timeline/clipLookup";
import { useTimelineUIStore } from "../../../stores/timeline/TimelineUIStore";
import { useTimelineUIStoreApi } from "../../../stores/timeline/TimelineInstance";
import { runAsOneUndoEntry } from "../../../stores/timeline/useTimelineHistoryBatch";
import { useTimelinePlaybackStore } from "../../../stores/timeline/TimelinePlaybackStore";
import { useStoreWithEqualityFn } from "zustand/traditional";
import { Clip } from "./Clip";
import {
  ContextMenu,
  AlertBanner,
  MOTION,
  MenuItemPrimitive,
  SPACING,
  getSpacingPx,
  Z_INDEX
} from "../../ui_primitives";
import { AddClipMenu } from "../AddClipMenu";
import { useAddBlockoutSet } from "../../../hooks/timeline/useAddBlockoutSet";
import { useNotificationStore } from "../../../stores/NotificationStore";
import { deserializeDragData } from "../../../lib/dragdrop";
import type { Asset } from "../../../stores/ApiTypes";
import { assetMediaType } from "../dnd/assetToClipAdapter";
import { useVideoAudioImport } from "../../../hooks/timeline/useVideoAudioImport";
import { useLongPress } from "../../../hooks/timeline/useLongPress";
import type { LongPressPoint } from "../../../hooks/timeline/useLongPress";
import { layoutTrackRows, scriptVoiceoverTrackId } from "./trackWindow";
import { AutomationCurveOverlay } from "./automation/AutomationCurveOverlay";
import type { AutomationLayoutInput } from "./automation/automationLayout";
import { trackRowHeightPx } from "./trackHeight";
import { useTimelineLayoutStore } from "../../../stores/timeline/TimelineLayoutStore";
import { useTimelineSimpleMode } from "../../../stores/timeline/TimelineEditorMode";
import { snapAssetDropMs } from "./dropSnap";
import { isStepPatternDrag, patternDropOps, snapPatternDropMs } from "./stepPatternDrop";
import { STEP_PATTERN_DRAG_TYPE } from "../stepSequencer/StepPatternBrowser";
import { useStepPatternOps } from "../stepSequencer/useStepPatternOps";
import { dropShotOnTrack, isShotDrag } from "../dnd/shotToClipAdapter";
import { trackSelectDirection, trackSelectIds } from "./trackSelect";

/** Two bars of 4/4 at 120 BPM — what an empty midi clip is sized to. */
const DEFAULT_MIDI_CLIP_DURATION_MS = 4000;

const NO_CLIP_IDS: string[] = [];
/** Duration (ms) the mismatch warning banner remains visible. */
const WARNING_DISMISS_MS = 3000;
/** A drop this close after a clip's end lands on that end. */
const DROP_SNAP_PX = 24;
/** A touch that travels further than this is a swipe, not a tap-to-seek. */
const TAP_SLOP_PX = 8;

/** A band narrower than this on release was a click, not a marquee. */
const CLICK_SLOP_PX = 3;

const gapStyles = (theme: Theme, leftPx: number, widthPx: number) =>
  css({
    position: "absolute",
    top: 0,
    bottom: 0,
    left: leftPx,
    width: widthPx,
    pointerEvents: "none",
    backgroundColor: `rgba(${theme.vars.palette.primary.mainChannel} / 0.18)`,
    boxShadow: `inset 0 0 0 1px ${theme.vars.palette.primary.main}`
  });

const laneStyles = (
  theme: Theme,
  heightPx: number,
  visible: boolean,
  isRubberBanding: boolean,
  isDragOver: boolean,
  isDragReject: boolean,
  locked: boolean,
  muted: boolean
) =>
  css({
    position: "relative",
    width: "100%",
    height: heightPx,
    flexShrink: 0,
    backgroundColor: theme.vars.palette.background.default,
    // A locked lane reads as read-only through a faint diagonal hatch.
    backgroundImage: locked
      ? `repeating-linear-gradient(135deg, ${theme.vars.palette.c_overlay} 0 ${getSpacingPx(SPACING.xs)}, transparent ${getSpacingPx(SPACING.xs)} ${getSpacingPx(SPACING.md)})`
      : undefined,
    opacity: visible ? 1 : 0.55,
    borderBottom: `1px solid ${
      isDragReject
        ? theme.vars.palette.error.main
        : isDragOver
          ? theme.vars.palette.primary.main
          : theme.vars.palette.divider
    }`,
    outline: isDragOver
      ? `2px solid ${theme.vars.palette.primary.main}`
      : isDragReject
        ? `2px solid ${theme.vars.palette.error.main}`
        : "none",
    outlineOffset: "-2px",
    overflow: "hidden",
    cursor: isRubberBanding ? "crosshair" : "default",
    transition: `opacity ${MOTION.fast}`,
    // Clips on a muted sound track recede so the mute is visible in the lane.
    ...(muted
      ? { "& [data-timeline-clip-id]": { opacity: 0.5 } }
      : null),
    // Keyboard focus ring; a drag-over outline above takes precedence.
    ...(isDragOver || isDragReject
      ? null
      : {
          "&:focus-visible": {
            outline: `2px solid ${theme.vars.palette.primary.main}`,
            outlineOffset: -2
          }
        })
  });

interface TrackLaneProps {
  track: TimelineTrack;
  virtualizeClips?: boolean;
  collapsedFolderIds?: ReadonlySet<string>;
  /**
   * Show Automation is on for this track: the lane draws the shown
   * parameter's curve over its clips, this many px wide.
   */
  automationWidthPx?: number;
}

const CLIP_OVERSCAN_PX = 320;

export const TrackLane: React.FC<TrackLaneProps> = memo(({ track, virtualizeClips = false, collapsedFolderIds, automationWidthPx }) => {
  const theme = useTheme();
  const { t } = useTranslation();
  const timelineStore = useTimelineStoreApi();
  const msPerPx = useTimelineUIStore((s) => s.msPerPx);
  const uiStoreApi = useTimelineUIStoreApi();
  const patternOps = useStepPatternOps();
  const verticalZoom = useTimelineUIStore((s) => s.verticalZoom);
  const scrollLeftPx = useTimelineUIStore((s) =>
    virtualizeClips ? s.scrollLeftPx : 0
  );
  const lanesViewportWidthPx = useTimelineUIStore((s) =>
    virtualizeClips ? s.lanesViewportWidthPx : 0
  );
  const [pinnedClipId, setPinnedClipId] = useState<string | null>(null);
  const viewportWidthPx =
    lanesViewportWidthPx ||
    (typeof window === "undefined" ? 1024 : window.innerWidth);
  const windowStartMs =
    Math.max(0, scrollLeftPx - CLIP_OVERSCAN_PX - 4) * msPerPx;
  const windowEndMs =
    (scrollLeftPx + viewportWidthPx + CLIP_OVERSCAN_PX) * msPerPx;

  // Only this track's clip ids. clipIdsByTrack is cached per `clips` array
  // identity, so one store publish builds the index once for every lane.
  const clipIds = useStoreWithEqualityFn(
    timelineStore,
    (s) =>
      virtualizeClips
        ? visibleClipIdsByTrack(
            s.clips,
            track.id,
            windowStartMs,
            windowEndMs,
            pinnedClipId
          )
        : clipIdsByTrack(s.clips).get(track.id) ?? NO_CLIP_IDS,
    // Shallow-compare the resulting string array
    (a: string[], b: string[]) =>
      a.length === b.length && a.every((id, i) => id === b[i])
  );

  const clearSelection = useTimelineUIStore((s) => s.clearSelection);
  const selectedGap = useTimelineUIStore((s) =>
    s.selectedGap?.trackId === track.id ? s.selectedGap : null
  );
  const seek = useTimelinePlaybackStore((s) => s.seek);
  // A click on empty lane past the last clip parks the playhead at the end,
  // not on a black "No media" frame beyond it.
  const clampToSequence = useCallback(
    (timeMs: number): number => {
      const endMs = timelineStore.getState().durationMs;
      return Math.max(0, endMs > 0 ? Math.min(endMs, timeMs) : timeMs);
    },
    [timelineStore]
  );
  const setSelection = useTimelineUIStore((s) => s.setSelection);
  const setRubberBand = useTimelineUIStore((s) => s.setRubberBand);
  const addImportedClip = useTimelineStore((s) => s.addImportedClip);
  const addClip = useTimelineStore((s) => s.addClip);
  const addMidiClip = useTimelineStore((s) => s.addMidiClip);
  const closeGapAt = useTimelineStore((s) => s.closeGapAt);
  const resolveDropInStore = useTimelineStore((s) => s.resolveDrop);
  const importVideoWithAudio = useVideoAudioImport();

  const dawMode = useTimelineLayoutStore((s) => s.dawMode);
  const simpleMode = useTimelineSimpleMode();
  const heightPx = trackRowHeightPx(track, dawMode) * verticalZoom;

  const laneRef = useRef<HTMLDivElement>(null);
  const pinClipDuringPointerGesture = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!virtualizeClips || e.button !== 0) return;
      const target = e.target;
      if (!(target instanceof Element)) return;
      const clipElement = target.closest<HTMLElement>("[data-timeline-clip-id]");
      if (clipElement) setPinnedClipId(clipElement.dataset.timelineClipId ?? null);
    },
    [virtualizeClips]
  );
  useEffect(() => {
    if (!pinnedClipId) return;
    const release = () => setPinnedClipId(null);
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", release);
    return () => {
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", release);
    };
  }, [pinnedClipId]);
  const isRubberBandingRef = useRef(false);
  /** Band origin in lanes-content space. */
  const rbStartRef = useRef({ x: 0, y: 0 });
  /** Selection snapshot taken at pointerdown when Shift is held (union mode). */
  const rbBaseSelectionRef = useRef<Set<string> | null>(null);
  /** Every clip, snapshotted at pointerdown. The band can reach any lane, so
   *  the hit-test is not limited to this track; the clip list doesn't change
   *  during the gesture, so the full array is read once instead of per move. */
  const rbClipsRef = useRef<
    Array<{
      id: string;
      trackId: string;
      startMs: number;
      durationMs: number;
    }>
  >([]);
  /** Each lane's vertical extent in lanes-content space, snapshotted at
   *  pointerdown alongside the clips. Lanes don't move during the gesture. */
  const rbTrackBoundsRef = useRef<
    Map<string, { top: number; bottom: number }>
  >(new Map());
  /** Coalesces selection updates to one per animation frame. */
  const rbLastAppliedRef = useRef<{
    startMs: number;
    endMs: number;
    topPx: number;
    bottomPx: number;
  } | null>(null);
  /** Lanes container rect, captured once at pointerdown. The container can't
   *  move during a captured rubber-band gesture, so pointermove reuses this
   *  instead of calling getBoundingClientRect() (forces layout) per move. */
  const rbContainerRectRef = useRef<DOMRect | null>(null);
  /** A touch on empty lane that may still be a tap. It seeks on release only
   *  if it neither travelled (a swipe scrolls) nor was cancelled or held into
   *  the lane menu. */
  const touchTapRef = useRef<{
    pointerId: number;
    x: number;
    y: number;
  } | null>(null);
  /** True while this lane owns a band gesture — drives the lane cursor only,
   *  the band rect itself lives in the UI store so the overlay can draw it
   *  across lanes. */
  const [isRubberBanding, setIsRubberBanding] = useState(false);

  const [isDragOver, setIsDragOver] = useState(false);
  const [isDragReject, setIsDragReject] = useState(false);
  const [dropWarning, setDropWarning] = useState<string | null>(null);
  const warningTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [contextMenuPos, setContextMenuPos] = useState<{
    x: number;
    y: number;
    startMs: number;
  } | null>(null);
  const [addClipState, setAddClipState] = useState<{
    x: number;
    y: number;
    startMs: number;
  } | null>(null);
  const [addClipAnchorEl, setAddClipAnchorEl] = useState<HTMLElement | null>(
    null
  );

  // Clear any pending warning timer / scheduled selection frame on unmount
  useEffect(() => {
    return () => {
      if (warningTimerRef.current !== null) {
        clearTimeout(warningTimerRef.current);
      }
    };
  }, []);

  const showWarning = useCallback((message: string, isReject = false) => {
    setDropWarning(message);
    setIsDragReject(isReject);
    if (warningTimerRef.current !== null) {
      clearTimeout(warningTimerRef.current);
    }
    warningTimerRef.current = setTimeout(() => {
      setDropWarning(null);
      setIsDragReject(false);
      warningTimerRef.current = null;
    }, WARNING_DISMISS_MS);
  }, []);

  /**
   * Returns true if the dataTransfer looks like an asset drag (single or multi).
   * The legacy "asset" key is only set by single-asset drags; "selectedAssetIds"
   * is set by multi-asset drags. We intentionally do NOT check DRAG_DATA_MIME
   * alone because that MIME type is shared with create-node and other drag types.
   */
  const isAssetDrag = useCallback((e: React.DragEvent): boolean => {
    // Check for both the unified MIME type and the legacy "asset" key.
    // useAssetActions sets both for backward compatibility: serializeDragData
    // writes DRAG_DATA_MIME, and a separate line writes the legacy "asset" key.
    return (
      e.dataTransfer.types.includes("asset") ||
      e.dataTransfer.types.includes("selectedAssetIds")
    );
  }, []);

  const handleAssetDragOver = useCallback(
    (e: React.DragEvent<HTMLDivElement>) => {
      if (isStepPatternDrag(e.dataTransfer)) {
        // A pattern region needs a MIDI lane (SQ43).
        if (track.type !== "midi" || track.locked) return;
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = "copy";
        setIsDragOver(true);
        return;
      }
      if (!isAssetDrag(e) && !isShotDrag(e.dataTransfer)) {
        return;
      }
      if (track.locked) {
        // Locked lane: no drop affordance (no preventDefault).
        e.dataTransfer.dropEffect = "none";
        return;
      }
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
      setIsDragOver(true);
    },
    [isAssetDrag, track.locked, track.type]
  );

  const handleAssetDragLeave = useCallback(
    (e: React.DragEvent<HTMLDivElement>) => {
      // Only clear when leaving the lane itself (not a child element).
      // relatedTarget is null or an Element, both of which are Nodes.
      if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget)) {
        setIsDragOver(false);
        setIsDragReject(false);
      }
    },
    []
  );

  /** A storyboard shot dropped on the lane becomes a clip linked to the shot. */
  const handleShotDrop = useCallback(
    (e: React.DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      e.stopPropagation();
      if (track.locked) {
        showWarning(t("i18n-next73.trackLane.locked"), true);
        return;
      }
      const dragData = deserializeDragData(e.dataTransfer);
      if (dragData?.type !== "storyboard-shot") {
        return;
      }
      const shot = dragData.payload;
      if (!clipFitsTrack(shot.placement.mediaType, track.type)) {
        showWarning(
          t("i18n-next73.trackLane.incompatibleMedia", {
            mediaType: shot.placement.mediaType,
            trackType: track.type,
            expected: t("i18n-next73.trackLane.videoOrOverlay")
          }),
          true
        );
        return;
      }
      const rect = e.currentTarget.getBoundingClientRect();
      const pointerMs = Math.max(0, Math.round((e.clientX - rect.left) * msPerPx));
      const dropMode = useTimelineUIStore.getState().dropMode;
      const startMs =
        dropMode === "overlap"
          ? pointerMs
          : snapAssetDropMs(
              timelineStore.getState().clips,
              track.id,
              pointerMs,
              DROP_SNAP_PX * msPerPx
            );
      dropShotOnTrack(timelineStore, shot, track.id, startMs, dropMode);
    },
    [track.locked, track.type, track.id, msPerPx, timelineStore, showWarning, t]
  );

  const handleAssetDrop = useCallback(
    (e: React.DragEvent<HTMLDivElement>) => {
      setIsDragOver(false);
      setIsDragReject(false);

      if (isShotDrag(e.dataTransfer)) {
        handleShotDrop(e);
        return;
      }
      if (isStepPatternDrag(e.dataTransfer)) {
        if (track.type !== "midi" || track.locked) return;
        e.preventDefault();
        e.stopPropagation();
        const patternId = e.dataTransfer.getData(STEP_PATTERN_DRAG_TYPE);
        if (!patternId) return;
        const rect = e.currentTarget.getBoundingClientRect();
        const atMs = snapPatternDropMs((e.clientX - rect.left) * msPerPx, timelineStore.getState(), uiStoreApi.getState());
        // The new region resolves overlaps by the Drag mode, as other region drops do.
        const dropMode = uiStoreApi.getState().dropMode;
        patternOps
          .run(patternDropOps(patternId, atMs, track.id), { afterWrite: (created) => resolveDropInStore(created, dropMode) })
          .catch((err: unknown) => showWarning(err instanceof Error ? err.message : String(err), true));
        return;
      }
      if (!isAssetDrag(e)) {
        return;
      }

      e.preventDefault();
      e.stopPropagation();

      if (track.locked) {
        showWarning(t("i18n-next73.trackLane.locked"), true);
        return;
      }

      const dragData = deserializeDragData(e.dataTransfer);
      if (!dragData) {
        return;
      }

      // Multi-asset drags are not supported for clip creation — guide the user.
      if (dragData.type === "assets-multiple") {
        showWarning(t("i18n-next73.trackLane.singleAsset"), true);
        return;
      }

      // Resolve asset: only single-asset drags are supported for clip creation
      let asset: Asset | null = null;
      if (dragData.type === "asset") {
        asset = dragData.payload;
      }

      if (!asset) {
        return;
      }

      const mediaType = assetMediaType(asset.content_type, asset.name);
      if (!mediaType) {
        showWarning(t("i18n-next73.trackLane.unsupportedMedia", { name: asset.name }));
        return;
      }

      if (!clipFitsTrack(mediaType, track.type)) {
        const expected =
          mediaType === "audio" ? t("i18n-next73.trackLane.audio") : t("i18n-next73.trackLane.videoOrOverlay");
        showWarning(
          t("i18n-next73.trackLane.incompatibleMedia", { mediaType, trackType: track.type, expected }),
          true
        );
        return;
      }

      // The lane lives inside the scrolling lanes container, so lane-local
      // coordinates are already content-space — no scroll offset needed.
      const rect = e.currentTarget.getBoundingClientRect();
      const dropX = e.clientX - rect.left;
      const pointerMs = Math.max(0, Math.round(dropX * msPerPx));
      const dropMode = useTimelineUIStore.getState().dropMode;
      // Overlap mode stacks clips on purpose, so only the other modes snap a
      // drop in a clip's second half to its end.
      const startMs =
        dropMode === "overlap"
          ? pointerMs
          : snapAssetDropMs(
              timelineStore.getState().clips,
              track.id,
              pointerMs,
              DROP_SNAP_PX * msPerPx
            );

      // Video dropped on a video or overlay track: also create a linked audio
      // clip from the video's audio track, as native does. Everything else
      // imports as a single clip.
      if (
        mediaType === "video" &&
        (track.type === "video" || track.type === "overlay")
      ) {
        void importVideoWithAudio(asset, track.id, startMs, dropMode);
      } else {
        // Add and drop resolution are one undo entry.
        runAsOneUndoEntry(timelineStore, () => {
          const newId = addImportedClip(asset, track.id, startMs);
          resolveDropInStore(new Set([newId]), dropMode);
        });
      }
    },
    [
      isAssetDrag,
      track.type,
      track.id,
      track.locked,
      timelineStore,
      msPerPx,
      addImportedClip,
      resolveDropInStore,
      importVideoWithAudio,
      handleShotDrop,
      showWarning,
      t,
      uiStoreApi,
      patternOps
    ]
  );

  /** Open the lane menu at a viewport point, resolving the time under it. */
  const openLaneMenuAt = useCallback(
    (clientX: number, clientY: number, laneEl: HTMLDivElement) => {
      if (track.locked) {
        return;
      }
      const rect = laneEl.getBoundingClientRect();
      const dropX = clientX - rect.left;
      const startMs = Math.max(0, Math.round(dropX * msPerPx));
      setContextMenuPos({ x: clientX, y: clientY, startMs });
    },
    [track.locked, msPerPx]
  );

  // Touch equivalent of the right-click menu below: without it a phone has no
  // way to add a clip to an empty lane.
  const laneLongPress = useLongPress(
    useCallback(
      (point: LongPressPoint) => {
        const laneEl = laneRef.current;
        if (!laneEl || point.target !== laneEl) {
          return;
        }
        // The hold became a menu, not a band — drop the gesture pointerdown
        // started so releasing doesn't re-select or seek.
        touchTapRef.current = null;
        isRubberBandingRef.current = false;
        setIsRubberBanding(false);
        setRubberBand(null);
        openLaneMenuAt(point.clientX, point.clientY, laneEl);
      },
      [openLaneMenuAt, setRubberBand]
    )
  );

  const handleLanePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      // Only respond to primary button on the lane itself (not clips)
      if (e.target !== e.currentTarget) {
        return;
      }
      if (e.button !== 0) {
        return;
      }

      // Touch: a drag across empty lane means "scroll the timeline", so the
      // gesture is left to the scroller. Rubber-band marquee needs a second
      // pointer to hold a modifier and has no equivalent on a phone; only the
      // seek (on a tap's release) and the long-press menu below apply.
      // (Capturing the pointer here would also suppress the native scroll.)
      if (e.pointerType === "touch") {
        laneLongPress.start(e);
        touchTapRef.current = {
          pointerId: e.pointerId,
          x: e.clientX,
          y: e.clientY
        };
        return;
      }

      const selectDirection = trackSelectDirection(
        useTimelineUIStore.getState().activeTool
      );
      if (selectDirection) {
        const atMs =
          (e.clientX - e.currentTarget.getBoundingClientRect().left) * msPerPx;
        useTimelineUIStore
          .getState()
          .setSelection(
            trackSelectIds(
              useTimelineStore.getState().clips,
              atMs,
              selectDirection,
              e.shiftKey ? track.id : undefined
            )
          );
        return;
      }

      if (!e.shiftKey) {
        clearSelection();
        rbBaseSelectionRef.current = null;
      } else {
        // Shift+band: remember the existing selection so the band's contents
        // can be unioned with it instead of replacing it.
        rbBaseSelectionRef.current = new Set(
          useTimelineUIStore.getState().selectedClipIds
        );
      }

      const laneEl = e.currentTarget;
      // The band is measured against the lanes container so it can cross into
      // the lanes above and below this one. Standalone renders (tests) have no
      // container, in which case the starting lane is the whole space.
      const containerEl =
        laneEl.closest<HTMLElement>("[data-timeline-lanes]") ??
        laneEl.parentElement ??
        laneEl;
      const containerRect = containerEl.getBoundingClientRect();
      rbContainerRectRef.current = containerRect;

      // Snapshot the clips and each lane's vertical extent once — neither
      // changes during the band gesture, so the hit-test on pointermove reads
      // these instead of touching the DOM or re-filtering clips each frame.
      rbClipsRef.current = useTimelineStore.getState().clips.map((c) => ({
        id: c.id,
        trackId: c.trackId,
        startMs: c.startMs,
        durationMs: c.durationMs
      }));

      const bounds = new Map<string, { top: number; bottom: number }>();
      if (containerEl.dataset.virtualizedTracks) {
        const document = useTimelineStore.getState();
        const ui = useTimelineUIStore.getState();
        const automation: AutomationLayoutInput = {
          show: ui.showAutomation && !simpleMode,
          openTrackIds: ui.automationOpenTrackIds,
          shownParams: ui.automationShownParams
        };
        const { rows } = layoutTrackRows(
          document.tracks,
          document.scriptEnabled,
          ui.expandedFxTrackId,
          ui.verticalZoom,
          document.trackFolders,
          collapsedFolderIds,
          useTimelineLayoutStore.getState().dawMode,
          automation,
          scriptVoiceoverTrackId(document.clips)
        );
        rows.forEach((row) => {
          if (row.kind === "track") {
            bounds.set(row.track.id, {
              top: row.top,
              bottom:
                row.top +
                trackRowHeightPx(row.track, useTimelineLayoutStore.getState().dawMode) *
                  verticalZoom
            });
          }
        });
      } else {
        containerEl
          .querySelectorAll<HTMLElement>("[data-track-lane-id]")
          .forEach((el) => {
            const laneTrackId = el.dataset.trackLaneId;
            if (!laneTrackId) {
              return;
            }
            const laneRect = el.getBoundingClientRect();
            bounds.set(laneTrackId, {
              top: laneRect.top - containerRect.top,
              bottom: laneRect.bottom - containerRect.top
            });
          });
      }
      rbTrackBoundsRef.current = bounds;

      laneEl.setPointerCapture(e.pointerId);
      const localX = e.clientX - containerRect.left;
      rbStartRef.current = {
        x: localX,
        y: e.clientY - containerRect.top
      };
      isRubberBandingRef.current = true;

      // Move the playhead to the clicked position. The lanes container is
      // inside the scrolling element, so localX is already content-space.
      seek(clampToSequence(Math.round(localX * msPerPx)));
    },
    [clampToSequence, clearSelection, laneLongPress, msPerPx, seek, track.id, simpleMode]
  );

  // Apply the rubber-band selection for the given content-space range. Deduped
  // by range: pointer events that don't change the band (sub-pixel jitter, the
  // browser already coalesces moves to ~one per frame) skip the O(n) overlap
  // filter and the setSelection call entirely.
  const applyRubberBandSelection = useCallback(
    (startMs: number, endMs: number, topPx: number, bottomPx: number) => {
      const last = rbLastAppliedRef.current;
      if (
        last &&
        last.startMs === startMs &&
        last.endMs === endMs &&
        last.topPx === topPx &&
        last.bottomPx === bottomPx
      ) {
        return;
      }
      rbLastAppliedRef.current = { startMs, endMs, topPx, bottomPx };

      const trackBounds = rbTrackBoundsRef.current;
      const selected = rbClipsRef.current
        .filter((c) => {
          // A clip counts when the band covers both its lane vertically and
          // its span horizontally. Lane bounds are compared inclusively so a
          // lane the band only grazes still takes part, and so a lane that
          // measured zero-height (jsdom, display:none) is not dropped.
          const laneBounds = trackBounds.get(c.trackId);
          if (
            !laneBounds ||
            laneBounds.top > bottomPx ||
            laneBounds.bottom < topPx
          ) {
            return false;
          }
          const clipEnd = c.startMs + c.durationMs;
          return clipEnd > startMs && c.startMs < endMs;
        })
        .map((c) => c.id);

      // Shift+band unions with the selection snapshotted at pointerdown;
      // a plain band replaces the selection.
      const base = rbBaseSelectionRef.current;
      setSelection(base ? [...new Set([...base, ...selected])] : selected);
    },
    [setSelection]
  );

  const handleLanePointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      laneLongPress.move(e);
      const tap = touchTapRef.current;
      if (
        tap &&
        tap.pointerId === e.pointerId &&
        Math.hypot(e.clientX - tap.x, e.clientY - tap.y) > TAP_SLOP_PX
      ) {
        touchTapRef.current = null;
      }
      if (!isRubberBandingRef.current || e.buttons !== 1) {
        return;
      }
      const rect = rbContainerRectRef.current;
      if (!rect) {
        return;
      }
      const curX = e.clientX - rect.left;
      const curY = e.clientY - rect.top;

      const left = Math.min(rbStartRef.current.x, curX);
      const top = Math.min(rbStartRef.current.y, curY);
      const width = Math.abs(curX - rbStartRef.current.x);
      const height = Math.abs(curY - rbStartRef.current.y);

      setIsRubberBanding(true);
      setRubberBand({ left, top, width, height });

      // Compute which clips the rubber-band covers. The lanes container
      // renders inside the scrolling element, so container-local coordinates
      // are already content-space — no scroll offset.
      const rbStartMs = left * msPerPx;
      applyRubberBandSelection(
        rbStartMs,
        rbStartMs + width * msPerPx,
        top,
        top + height
      );
    },
    [laneLongPress, msPerPx, applyRubberBandSelection, setRubberBand]
  );

  const endLaneGesture = useCallback(() => {
    laneLongPress.cancel();
    touchTapRef.current = null;
    isRubberBandingRef.current = false;
    rbBaseSelectionRef.current = null;
    rbLastAppliedRef.current = null;
    rbClipsRef.current = [];
    rbTrackBoundsRef.current = new Map();
    rbContainerRectRef.current = null;
    setIsRubberBanding(false);
    setRubberBand(null);
  }, [laneLongPress, setRubberBand]);

  const handleLanePointerUp = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      // A plain click on empty lane between two clips selects that gap, so
      // Delete closes it (Premiere's gap selection).
      const band = rbLastAppliedRef.current;
      if (
        isRubberBandingRef.current &&
        rbBaseSelectionRef.current === null &&
        !track.locked &&
        (band === null || band.endMs - band.startMs <= CLICK_SLOP_PX * msPerPx)
      ) {
        const gap = findGap(
          timelineStore.getState().clips,
          track.id,
          rbStartRef.current.x * msPerPx
        );
        if (gap) {
          useTimelineUIStore
            .getState()
            .setSelectedGap({ trackId: track.id, ...gap });
        }
      }
      const tap = touchTapRef.current;
      if (
        tap &&
        tap.pointerId === e.pointerId &&
        Math.hypot(e.clientX - tap.x, e.clientY - tap.y) <= TAP_SLOP_PX
      ) {
        const rect = e.currentTarget.getBoundingClientRect();
        seek(clampToSequence(Math.round((e.clientX - rect.left) * msPerPx)));
      }
      endLaneGesture();
    },
    [
      clampToSequence,
      endLaneGesture,
      msPerPx,
      seek,
      timelineStore,
      track.id,
      track.locked
    ]
  );

  const handleLaneContextMenu = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      // Only on empty lane space — let clips handle their own context menu.
      if (e.target !== e.currentTarget) {
        return;
      }
      if (track.locked) {
        return;
      }
      e.preventDefault();
      openLaneMenuAt(e.clientX, e.clientY, e.currentTarget);
    },
    [track.locked, openLaneMenuAt]
  );

  // Read once per menu open, not subscribed: the lane must not re-render on
  // every clip mutation for a menu that is closed almost all the time.
  const menuGap =
    contextMenuPos === null
      ? null
      : findGap(timelineStore.getState().clips, track.id, contextMenuPos.startMs);

  const handleCloseGap = useCallback(() => {
    if (!contextMenuPos) {
      return;
    }
    closeGapAt(track.id, contextMenuPos.startMs);
    setContextMenuPos(null);
  }, [closeGapAt, contextMenuPos, track.id]);

  const handleAddClipFromMenu = useCallback(() => {
    if (!contextMenuPos) {
      return;
    }
    setAddClipState({
      x: contextMenuPos.x,
      y: contextMenuPos.y,
      startMs: contextMenuPos.startMs
    });
    setContextMenuPos(null);
  }, [contextMenuPos]);

  const handleAddText = useCallback(() => {
    if (!contextMenuPos) return;
    const clip = makeClip({
      trackId: track.id,
      startMs: contextMenuPos.startMs,
      durationMs: DEFAULT_TEXT_CLIP_DURATION_MS,
      name: t("i18n-next73.trackLane.textClipName"),
      mediaType: "text",
      sourceType: "imported",
      status: "generated",
      textStyle: {
        text: t("i18n-next73.trackLane.textClipContent"),
        fontSizePx: DEFAULT_TEXT_CLIP_FONT_SIZE_PX,
        color: DEFAULT_TEXT_CLIP_COLOR
      }
    });
    addClip(clip);
    setSelection([clip.id]);
    setContextMenuPos(null);
  }, [addClip, contextMenuPos, setSelection, t, track.id]);

  const addBlockoutSet = useAddBlockoutSet();
  const handleAddBlockoutSet = useCallback(() => {
    if (!contextMenuPos) return;
    const startMs = contextMenuPos.startMs;
    setContextMenuPos(null);
    void addBlockoutSet(track.id, startMs).catch((error: unknown) => {
      useNotificationStore.getState().addNotification({
        type: "error",
        content: t("i18n-next119.trackLane.addBlockoutSetFailed", {
          error: error instanceof Error ? error.message : String(error)
        })
      });
    });
  }, [addBlockoutSet, contextMenuPos, t, track.id]);

  const handleAddMidi = useCallback(() => {
    if (!contextMenuPos) return;
    // An empty two-bar container at 120 BPM. The notes come from the agent
    // (ui_timeline_set_notes) or, later, a piano roll; an empty clip is silent
    // rather than a placeholder tone.
    const clipId = addMidiClip({
      trackId: track.id,
      startMs: contextMenuPos.startMs,
      durationMs: DEFAULT_MIDI_CLIP_DURATION_MS
    });
    setSelection([clipId]);
    setContextMenuPos(null);
  }, [addMidiClip, contextMenuPos, setSelection, track.id]);

  const handleAddClipClose = useCallback(() => {
    setAddClipState(null);
    setAddClipAnchorEl(null);
  }, []);

  const isMutedSoundTrack =
    (track.type === "audio" || track.type === "midi") && !!track.muted;
  const laneCss = useMemo(
    () =>
      laneStyles(
        theme,
        heightPx,
        track.visible,
        isRubberBanding,
        isDragOver,
        isDragReject,
        track.locked,
        isMutedSoundTrack
      ),
    [
      theme,
      heightPx,
      track.visible,
      isRubberBanding,
      isDragOver,
      isDragReject,
      track.locked,
      isMutedSoundTrack
    ]
  );

  return (
    <div
      ref={laneRef}
      css={laneCss}
      data-testid={`track-lane-${track.id}`}
      data-track-lane-id={track.id}
      onPointerDownCapture={pinClipDuringPointerGesture}
      onPointerDown={handleLanePointerDown}
      onPointerMove={handleLanePointerMove}
      onPointerUp={handleLanePointerUp}
      onPointerCancel={endLaneGesture}
      onDragOver={handleAssetDragOver}
      onDragLeave={handleAssetDragLeave}
      onDrop={handleAssetDrop}
      onContextMenu={handleLaneContextMenu}
      role="listbox"
      tabIndex={0}
      aria-label={t("i18n-next73.trackLane.label", { name: track.name })}
      aria-multiselectable="true"
    >
      {selectedGap && (
        <div
          css={gapStyles(
            theme,
            selectedGap.startMs / msPerPx,
            (selectedGap.endMs - selectedGap.startMs) / msPerPx
          )}
          data-testid={`selected-gap-${track.id}`}
          aria-hidden
        />
      )}
      {clipIds.map((id) => (
        <Clip key={id} clipId={id} />
      ))}
      {automationWidthPx !== undefined && (
        <AutomationCurveOverlay track={track} widthPx={automationWidthPx} heightPx={heightPx} />
      )}

      {/* Right-click context menu (lane background) */}
      <ContextMenu
        open={contextMenuPos !== null}
        position={
          contextMenuPos
            ? { x: contextMenuPos.x, y: contextMenuPos.y }
            : null
        }
        onClose={() => setContextMenuPos(null)}
      >
        {/* Text is the one clip you can author outright — no workflow, no
            generation — so it sits at the top level rather than behind the
            generated-clip picker. */}
        {(track.type === "overlay" || track.type === "video") && (
          <MenuItemPrimitive
            label={t("i18n-next119.trackLane.addText")}
            icon={<TitleIcon fontSize="small" />}
            onClick={handleAddText}
          />
        )}
        {/* A blockout set is authored too: an empty 3D set and the free
            camera that films it, staged before any shot is generated. */}
        {track.type === "video" && (
          <MenuItemPrimitive
            label={t("i18n-next119.trackLane.addBlockoutSet")}
            icon={<CategoryOutlinedIcon fontSize="small" />}
            onClick={handleAddBlockoutSet}
          />
        )}
        {track.type === "midi" ? (
          <MenuItemPrimitive
            label={t("i18n-next119.trackLane.addMidiClip")}
            icon={<AddIcon fontSize="small" />}
            onClick={handleAddMidi}
          />
        ) : (
          <MenuItemPrimitive
            label={t("i18n-next119.trackLane.addGeneratedClipHere")}
            icon={<AddIcon fontSize="small" />}
            onClick={handleAddClipFromMenu}
          />
        )}
        {menuGap && (
          <MenuItemPrimitive
            label={t("i18n-next119.trackLane.closeGap")}
            icon={<CompressOutlinedIcon fontSize="small" />}
            onClick={handleCloseGap}
          />
        )}
      </ContextMenu>

      {/* Invisible anchor for AddClipMenu, positioned at click location */}
      {addClipState && (
        <div
          ref={setAddClipAnchorEl}
          style={{
            position: "fixed",
            top: addClipState.y,
            left: addClipState.x,
            width: 1,
            height: 1,
            pointerEvents: "none"
          }}
          aria-hidden="true"
        />
      )}

      {/* AddClipMenu — workflow picker */}
      {addClipState && addClipAnchorEl && (
        <AddClipMenu
          trackId={track.id}
          startMs={addClipState.startMs}
          trackType={track.type}
          anchorEl={addClipAnchorEl}
          onClose={handleAddClipClose}
        />
      )}

      {/* Mismatch / error warning banner (auto-dismissed) */}
      {dropWarning && (
        <div
          style={{
            position: "absolute",
            bottom: 4,
            left: 4,
            right: 4,
            zIndex: Z_INDEX.sticky + 10,
            pointerEvents: "none"
          }}
          aria-live="polite"
        >
          <AlertBanner severity="warning" compact>
            {dropWarning}
          </AlertBanner>
        </div>
      )}
    </div>
  );
});

TrackLane.displayName = "TrackLane";
