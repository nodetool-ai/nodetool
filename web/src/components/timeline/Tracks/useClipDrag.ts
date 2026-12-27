/**
 * useClipDrag
 *
 * The clip body's pointer gesture: move the clip along its lane, carry a
 * multi-selection with it, re-parent it into another lane, or — with the cut
 * tool active — split it where the pointer landed.
 *
 * Snapping happens here, not in the store: both edges of the primary clip are
 * resolved against a candidate set snapshotted at pointerdown, the closer hit
 * wins, and the store receives the already-snapped delta with snapping off.
 * Alt held disables it. The engaged candidate is published as the snap guide
 * and the clip's live geometry as the gesture readout.
 *
 * When the pointer nears either edge of the scroll container the lanes
 * auto-scroll, and the move is re-applied with the new scroll offset so the
 * clip keeps following the pointer.
 *
 * A drag that ends in pointercancel, or that a second touch turns into a
 * pinch, is abandoned: the document goes back to where it was at pointerdown
 * and leaves no undo entry.
 */

import { useCallback, useRef } from "react";
import type React from "react";

import {
  clipFitsTrack,
  groupDescendantIds,
  isGroupClip,
  sourceRate
} from "@nodetool-ai/timeline";
import type { TimelineClip, TimelineTrack } from "@nodetool-ai/timeline";
import {
  useTimelineStore,
  useTimelineStoreApi
} from "../../../stores/timeline/TimelineStore";
import { findClipById } from "../../../stores/timeline/clipLookup";
import { cloneClips } from "../../../stores/timeline/clipboardOps";
import {
  runAsOneUndoEntry,
  useTimelineHistoryBatch
} from "../../../stores/timeline/useTimelineHistoryBatch";
import { useTimelineUIStore } from "../../../stores/timeline/TimelineUIStore";
import { useTimelinePlaybackStore } from "../../../stores/timeline/TimelinePlaybackStore";
import type { useLongPress } from "../../../hooks/timeline/useLongPress";
import type { TimelineTool } from "../../../stores/timeline/TimelineUIStore";
import {
  clearGestureFeedback,
  collectSnapCandidates,
  publishGestureFeedback,
  readoutFor,
  snapClipWindow,
  snapGridSpecFrom
} from "./clipSnap";
import { planSlip } from "./useClipSourceSlip";
import { trackSelectDirection, trackSelectIds } from "./trackSelect";

/** Clip-side wrapper over the shared rule: the authored kinds ("overlay",
 *  "text", "shape", "group") sit on picture tracks, audio on audio tracks and
 *  midi on midi tracks. */
export function isClipCompatibleWithTrack(
  clipMediaType: TimelineClip["mediaType"],
  trackType: TimelineTrack["type"]
): boolean {
  return clipFitsTrack(clipMediaType, trackType);
}

/** Pointer travel below which a press is a click, not a drag. */
const DRAG_THRESHOLD_PX = 3;

/** Distance from a scroll-container edge inside which auto-scroll engages. */
export const AUTO_SCROLL_EDGE_PX = 32;
/** Fastest auto-scroll, reached when the pointer is at or past the edge. */
export const AUTO_SCROLL_MAX_PX_PER_FRAME = 24;

const SCROLL_AREA_SELECTOR = "[data-testid='tracks-scroll-area']";

function isTrackLocked(tracks: readonly TimelineTrack[], trackId: string) {
  return tracks.find((t) => t.id === trackId)?.locked ?? false;
}

/**
 * Signed auto-scroll speed for a pointer x against the container's edges:
 * negative scrolls left, positive right, 0 outside both edge zones. Grows
 * linearly with how far into the zone the pointer is, capped at the max.
 */
export function autoScrollSpeed(
  pointerX: number,
  rect: { left: number; right: number }
): number {
  const leftOvershoot = rect.left + AUTO_SCROLL_EDGE_PX - pointerX;
  const rightOvershoot = pointerX - (rect.right - AUTO_SCROLL_EDGE_PX);
  const scale = AUTO_SCROLL_MAX_PX_PER_FRAME / AUTO_SCROLL_EDGE_PX;
  if (leftOvershoot > 0) {
    return -Math.min(AUTO_SCROLL_MAX_PX_PER_FRAME, leftOvershoot * scale);
  }
  if (rightOvershoot > 0) {
    return Math.min(AUTO_SCROLL_MAX_PX_PER_FRAME, rightOvershoot * scale);
  }
  return 0;
}

interface UseClipDragOptions {
  clip: TimelineClip | undefined;
  clipId: string;
  msPerPx: number;
  activeTool: TimelineTool;
  /** True when the clip or its track is locked: the gesture is refused. */
  interactionLocked: boolean;
  longPress: ReturnType<typeof useLongPress>;
  /** Source length, which bounds a Slip tool drag. */
  sourceDurationMs?: number;
}

interface ClipDragHandlers {
  handleDragPointerDown: (e: React.PointerEvent<HTMLDivElement>) => void;
  /** True from the first effective move until just after pointerup, so the
   *  click that follows a drag can be told apart from a plain click. */
  isDraggingRef: React.MutableRefObject<boolean>;
}

export function useClipDrag({
  clip,
  clipId,
  msPerPx,
  activeTool,
  interactionLocked,
  longPress,
  sourceDurationMs
}: UseClipDragOptions): ClipDragHandlers {
  const updateClipDragPreview = useTimelineStore(
    (s) => s.updateClipDragPreview
  );
  const commitClipDragPreview = useTimelineStore(
    (s) => s.commitClipDragPreview
  );
  const cancelClipDragPreview = useTimelineStore(
    (s) => s.cancelClipDragPreview
  );
  const splitClipAtTime = useTimelineStore((s) => s.splitClipAtTime);
  const patchClip = useTimelineStore((s) => s.patchClip);
  const slideClip = useTimelineStore((s) => s.slideClip);

  // Undo batching: the gesture mutates the store on every pointermove. begin()
  // on pointerdown, mark() after each mutation (pauses history once the
  // pre-gesture state has actually been checkpointed), end() on pointerup —
  // so one undo step reverts the whole drag.
  const history = useTimelineHistoryBatch({ survivesUnmount: true });
  const storeApi = useTimelineStoreApi();

  const dragStartXRef = useRef(0);
  const dragStartMsRef = useRef(0);
  const isDraggingRef = useRef(false);
  // Live zoom: the gesture is tracked in time units, so a zoom mid-drag must
  // not reinterpret pixels travelled at the old scale (F22).
  const msPerPxRef = useRef(msPerPx);
  msPerPxRef.current = msPerPx;

  // Slip tool: the pointer drags the source under the clip. Moving right
  // shows earlier source, as in Premiere, so the picture follows the hand.
  const beginSlipDrag = useCallback(
    (e: React.PointerEvent<HTMLDivElement>, target: TimelineClip) => {
      const pointerId = e.pointerId;
      const startX = e.clientX;
      const inAtStart = target.inPointMs ?? 0;
      history.begin();
      const onMove = (ev: PointerEvent): void => {
        if (ev.pointerId !== pointerId) return;
        const fresh = findClipById(useTimelineStore.getState().clips, target.id);
        if (!fresh) return;
        const wantedIn =
          inAtStart -
          (ev.clientX - startX) * msPerPxRef.current * sourceRate(fresh);
        const patches = planSlip(
          useTimelineStore.getState(),
          fresh,
          wantedIn - (fresh.inPointMs ?? 0),
          sourceDurationMs
        );
        if (!patches) return;
        isDraggingRef.current = true;
        runAsOneUndoEntry(storeApi, () => {
          for (const p of patches) {
            patchClip(p.id, p.patch);
          }
        });
        history.mark();
      };
      const onEnd = (ev: PointerEvent): void => {
        if (ev.pointerId !== pointerId) return;
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onEnd);
        window.removeEventListener("pointercancel", onEnd);
        history.end();
        // Let the click that follows see the drag, then clear the flag.
        setTimeout(() => {
          isDraggingRef.current = false;
        }, 0);
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onEnd);
      window.addEventListener("pointercancel", onEnd);
    },
    [history, patchClip, sourceDurationMs, storeApi]
  );

  // Slide tool: the clip follows the pointer with its source fixed, and the
  // clips either side of it trim to keep the cuts against it.
  const beginSlideDrag = useCallback(
    (e: React.PointerEvent<HTMLDivElement>, target: TimelineClip) => {
      const pointerId = e.pointerId;
      const startX = e.clientX;
      const startMsAtDown = target.startMs;
      history.begin();
      const onMove = (ev: PointerEvent): void => {
        if (ev.pointerId !== pointerId) return;
        const fresh = findClipById(useTimelineStore.getState().clips, target.id);
        if (!fresh) return;
        const wantedMs =
          startMsAtDown + (ev.clientX - startX) * msPerPxRef.current;
        isDraggingRef.current = true;
        slideClip(target.id, wantedMs - fresh.startMs);
        history.mark();
      };
      const onEnd = (ev: PointerEvent): void => {
        if (ev.pointerId !== pointerId) return;
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onEnd);
        window.removeEventListener("pointercancel", onEnd);
        history.end();
        setTimeout(() => {
          isDraggingRef.current = false;
        }, 0);
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onEnd);
      window.addEventListener("pointercancel", onEnd);
    },
    [history, slideClip]
  );

  const handleDragPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!clip || (e.pointerType === "touch" && !e.isPrimary)) {
        return;
      }
      if (interactionLocked) {
        // A locked clip does not drag, but a touch hold still opens its menu,
        // which is where Unlock lives on a phone.
        longPress.start(e);
        const pointerId = e.pointerId;
        const onMove = (ev: PointerEvent): void => {
          if (ev.pointerId === pointerId) longPress.move(ev);
        };
        const onEnd = (ev: PointerEvent): void => {
          if (ev.pointerId !== pointerId) return;
          longPress.cancel();
          window.removeEventListener("pointermove", onMove);
          window.removeEventListener("pointerup", onEnd);
          window.removeEventListener("pointercancel", onEnd);
        };
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onEnd);
        window.addEventListener("pointercancel", onEnd);
        return;
      }
      // Cut tool: split the clip at the pointer's ms position instead of
      // initiating a drag. Skip primary-button check so pen/touch also work.
      if (activeTool === "cut" && e.button === 0) {
        e.preventDefault();
        e.stopPropagation();
        const rect = e.currentTarget.getBoundingClientRect();
        const localPx = e.clientX - rect.left;
        const atMs = clip.startMs + localPx * msPerPx;
        // Refuse no-op splits at the clip boundaries.
        if (atMs > clip.startMs && atMs < clip.startMs + clip.durationMs) {
          splitClipAtTime(clip.id, atMs);
        }
        return;
      }
      if (activeTool === "slip" && e.button === 0) {
        e.preventDefault();
        e.stopPropagation();
        beginSlipDrag(e, clip);
        return;
      }
      if (activeTool === "slide" && e.button === 0) {
        e.preventDefault();
        e.stopPropagation();
        beginSlideDrag(e, clip);
        return;
      }
      // Hand and Zoom act on the lanes; the scroll area handles them.
      if (activeTool === "hand" || activeTool === "zoom") {
        return;
      }
      const selectDirection = trackSelectDirection(activeTool);
      if (selectDirection && e.button === 0) {
        const rect = e.currentTarget.getBoundingClientRect();
        const atMs = clip.startMs + (e.clientX - rect.left) * msPerPx;
        const ids = trackSelectIds(
          useTimelineStore.getState().clips,
          atMs,
          selectDirection,
          e.shiftKey ? clip.trackId : undefined
        );
        // The clicked clip leads the selection, so the drag below moves the
        // whole block with it.
        useTimelineUIStore
          .getState()
          .setSelection([clip.id, ...ids.filter((id) => id !== clip.id)]);
      }
      e.preventDefault();
      e.stopPropagation();

      // We use window-level pointer listeners (not setPointerCapture on this
      // element) because moveClip(id, _, toTrackId) re-parents the clip into
      // a different TrackLane mid-drag, which would unmount the captured
      // element and abort the gesture. Window listeners survive remounts.
      const pointerId = e.pointerId;
      const dragStartY = e.clientY;
      const dragStartTrackId = clip.trackId;
      dragStartXRef.current = e.clientX;
      dragStartMsRef.current = clip.startMs;
      isDraggingRef.current = false;
      longPress.start(e);
      history.begin();

      // The scroll container, for edge auto-scroll. Its rect and scroll
      // offset are captured once: the container does not move during a drag,
      // and the pixel delta must include how far the lanes scrolled since
      // pointerdown or the clip would fall behind the pointer.
      const scrollArea =
        e.currentTarget.closest<HTMLElement>(SCROLL_AREA_SELECTOR);
      const scrollAreaRect = scrollArea?.getBoundingClientRect() ?? null;
      let scrollLeftAtStart = scrollArea?.scrollLeft ?? 0;
      // Time already travelled before the last zoom change, plus the zoom it
      // was measured at.
      let travelledMs = 0;
      let gestureMsPerPx = msPerPxRef.current;

      // Snapshot the snap candidates ONCE at gesture start. Only the dragged
      // clip (and, in a multi-selection, its companions) moves, and those are
      // excluded, so the set is stable for the whole gesture.
      const dragStartState = useTimelineStore.getState();
      const dragStartPlayheadMs = useTimelinePlaybackStore
        .getState()
        .getTimeMs();
      const startSelection = useTimelineUIStore.getState().selectedClipIds;
      const excludeIds = new Set<string>([clipId]);
      if (startSelection.has(clipId) && startSelection.size > 1) {
        for (const id of startSelection) {
          excludeIds.add(id);
        }
      }
      const snapCandidates = collectSnapCandidates(
        dragStartState.clips,
        dragStartState.durationMs,
        dragStartPlayheadMs,
        excludeIds,
        snapGridSpecFrom(dragStartState, useTimelineUIStore.getState())
      );

      // Cross-track hit-test is sampled at most once per animation frame.
      // document.elementsFromPoint forces layout/style work, so calling it on
      // every pointermove (~60–120×/s) is costly; we coalesce to one sample
      // per frame using the latest pointer coordinates.
      let crossTrackTargetId: string | undefined;
      // Alt at pointerdown duplicates, as in Premiere and Final Cut: copies
      // stay where the clips were and the clips themselves follow the
      // pointer. Alt pressed later in the drag still bypasses snapping.
      const duplicating = e.altKey && activeTool === "select";
      let duplicated = false;
      let lastPointer = { x: e.clientX, y: e.clientY, altKey: e.altKey };
      let hitTestRafId: number | null = null;
      const sampleCrossTrack = () => {
        hitTestRafId = null;
        const state = useTimelineStore.getState();
        const freshClip = findClipById(state.clips, clipId);
        if (!freshClip) return;
        const elements = document.elementsFromPoint(
          lastPointer.x,
          lastPointer.y
        );
        let foundLaneId: string | undefined;
        for (const el of elements) {
          if (!(el instanceof HTMLElement)) continue;
          const lane = el.closest<HTMLElement>("[data-track-lane-id]");
          if (lane) {
            foundLaneId = lane.dataset.trackLaneId;
            break;
          }
        }
        if (foundLaneId && foundLaneId !== dragStartTrackId) {
          const targetTrack = state.tracks.find((t) => t.id === foundLaneId);
          if (
            targetTrack &&
            !targetTrack.locked &&
            isClipCompatibleWithTrack(freshClip.mediaType, targetTrack.type)
          ) {
            crossTrackTargetId = targetTrack.id;
            return;
          }
        }
        crossTrackTargetId = undefined;
      };

      // The Alt-drag copies: the clips that will move, their group children
      // and, under linked selection, their linked partners, cloned in place
      // and held in the transient preview until pointer-up commits them.
      let pendingCopies: TimelineClip[] | undefined;
      let lastDeltaMs = 0;
      const createCopies = (
        state: ReturnType<typeof useTimelineStore.getState>
      ): TimelineClip[] => {
        const selection = useTimelineUIStore.getState().selectedClipIds;
        const ids = new Set(
          selection.has(clipId) && selection.size > 1 ? selection : [clipId]
        );
        for (const c of state.clips) {
          if (ids.has(c.id) && isGroupClip(c)) {
            for (const id of groupDescendantIds(state.clips, c.id)) ids.add(id);
          }
        }
        if (state.linkedSelection) {
          const links = new Set(
            state.clips
              .filter((c) => ids.has(c.id) && c.linkId !== undefined)
              .map((c) => c.linkId)
          );
          for (const c of state.clips) {
            if (c.linkId !== undefined && links.has(c.linkId)) ids.add(c.id);
          }
        }
        return cloneClips(state.clips.filter((c) => ids.has(c.id)));
      };

      // Update the transient drag preview for the latest known pointer
      // position. Nothing is written to the live session or undo stack until
      // pointer-up commits a single atomic move + drop-resolution op.
      const applyMove = () => {
        const state = useTimelineStore.getState();
        const freshClip = findClipById(state.clips, clipId);
        if (
          !freshClip ||
          freshClip.locked ||
          isTrackLocked(state.tracks, freshClip.trackId)
        ) {
          return;
        }

        if (msPerPxRef.current !== gestureMsPerPx) {
          // Zoom changed: bank the time moved at the old scale and re-anchor
          // the pixel origin at the current pointer and scroll offset.
          const oldDeltaPx =
            lastPointer.x -
            dragStartXRef.current +
            ((scrollArea?.scrollLeft ?? 0) - scrollLeftAtStart);
          travelledMs += oldDeltaPx * gestureMsPerPx;
          dragStartXRef.current = lastPointer.x;
          scrollLeftAtStart = scrollArea?.scrollLeft ?? 0;
          gestureMsPerPx = msPerPxRef.current;
        }
        const msPerPx = gestureMsPerPx;
        const scrollDeltaPx = (scrollArea?.scrollLeft ?? 0) - scrollLeftAtStart;
        const deltaPx = lastPointer.x - dragStartXRef.current + scrollDeltaPx;
        if (!isDraggingRef.current && Math.hypot(deltaPx, lastPointer.y - dragStartY) < DRAG_THRESHOLD_PX) {
          return;
        }
        isDraggingRef.current = true;
        if (duplicating && !duplicated) {
          duplicated = true;
          pendingCopies = createCopies(state);
        }

        const rawStartMs = Math.max(
          0,
          dragStartMsRef.current + travelledMs + deltaPx * msPerPx
        );
        const { startMs: targetStartMs, guideMs } =
          (lastPointer.altKey && !duplicating) ||
          !useTimelineUIStore.getState().snapEnabled
          ? { startMs: rawStartMs, guideMs: null }
          : snapClipWindow(
              rawStartMs,
              freshClip.durationMs,
              snapCandidates,
              msPerPx
            );
        const deltaFromStartMs = Math.max(0, targetStartMs) - dragStartMsRef.current;
        lastDeltaMs = deltaFromStartMs;

        const ui = useTimelineUIStore.getState();
        const { selectedClipIds } = ui;
        const isMulti =
          selectedClipIds.has(freshClip.id) && selectedClipIds.size > 1;
        const movingSelection = isMulti ? selectedClipIds : new Set([clipId]);

        updateClipDragPreview(
          freshClip.id,
          movingSelection,
          deltaFromStartMs,
          crossTrackTargetId,
          pendingCopies
        );

        const movedClip = findClipById(
          useTimelineStore.getState().clips,
          clipId
        );
        if (movedClip) {
          // The store clamps at t=0; a snap that got clamped away is no snap.
          const applied = movedClip.startMs === targetStartMs ? guideMs : null;
          publishGestureFeedback(ui, applied, readoutFor(movedClip, "move"));
        }
      };

      // Edge auto-scroll: one rAF loop that runs only while the pointer is in
      // an edge zone and the container can still scroll that way.
      let autoScrollRafId: number | null = null;
      const stopAutoScroll = () => {
        if (autoScrollRafId !== null) {
          cancelAnimationFrame(autoScrollRafId);
          autoScrollRafId = null;
        }
      };
      const autoScrollStep = () => {
        autoScrollRafId = null;
        if (!scrollArea || !scrollAreaRect) return;
        const speed = autoScrollSpeed(lastPointer.x, scrollAreaRect);
        if (speed === 0) return;
        const maxScrollLeft = scrollArea.scrollWidth - scrollArea.clientWidth;
        const next = Math.max(
          0,
          Math.min(maxScrollLeft, scrollArea.scrollLeft + speed)
        );
        if (next === scrollArea.scrollLeft) return;
        scrollArea.scrollLeft = next;
        applyMove();
        autoScrollRafId = requestAnimationFrame(autoScrollStep);
      };
      const updateAutoScroll = () => {
        if (!scrollAreaRect) return;
        const inZone = autoScrollSpeed(lastPointer.x, scrollAreaRect) !== 0;
        if (!inZone) {
          stopAutoScroll();
        } else if (autoScrollRafId === null) {
          autoScrollRafId = requestAnimationFrame(autoScrollStep);
        }
      };

      const onMove = (ev: PointerEvent) => {
        if (ev.pointerId !== pointerId) {
          return;
        }
        longPress.move(ev);
        if (ev.buttons !== 1) return;
        lastPointer = { x: ev.clientX, y: ev.clientY, altKey: ev.altKey };
        // Sampled at most once per frame; the latest known target is applied
        // immediately so the clip still follows the cursor into a new lane.
        if (hitTestRafId === null) {
          hitTestRafId = requestAnimationFrame(sampleCrossTrack);
        }
        applyMove();
        if (isDraggingRef.current) {
          updateAutoScroll();
        }
      };

      const finish = (ev: PointerEvent, completed: boolean) => {
        longPress.cancel();
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUpOrCancel);
        window.removeEventListener("pointercancel", onUpOrCancel);
        window.removeEventListener("pointerdown", onOtherPointerDown);
        if (hitTestRafId !== null) {
          cancelAnimationFrame(hitTestRafId);
          hitTestRafId = null;
        }
        stopAutoScroll();
        if (isDraggingRef.current && completed) {
          sampleCrossTrack();
          applyMove();
        }
        clearGestureFeedback(useTimelineUIStore.getState());
        if (isDraggingRef.current && !completed) {
          cancelClipDragPreview();
          pendingCopies = undefined;
        }
        if (isDraggingRef.current && completed) {
          // Commit one atomic move + drop-resolution operation (plus any
          // Alt-drag copies). Ctrl/Cmd on release forces insert; otherwise the
          // toolbar's drop mode applies.
          const ui = useTimelineUIStore.getState();
          const moved =
            ui.selectedClipIds.has(clipId) && ui.selectedClipIds.size > 1
              ? new Set(ui.selectedClipIds)
              : new Set([clipId]);
          commitClipDragPreview(
            clipId,
            moved,
            lastDeltaMs,
            crossTrackTargetId,
            ev.ctrlKey || ev.metaKey ? "insert" : ui.dropMode,
            pendingCopies
          );
          pendingCopies = undefined;
          history.mark();
        }
        history.end();
        // Defer dragging flag reset so the synthetic click that follows
        // pointerup is still suppressed by handleClick.
        const wasDragging = isDraggingRef.current;
        if (wasDragging) {
          setTimeout(() => {
            isDraggingRef.current = false;
          }, 0);
        } else {
          isDraggingRef.current = false;
        }
      };

      function onUpOrCancel(ev: PointerEvent) {
        if (ev.pointerId !== pointerId) {
          return;
        }
        finish(ev, ev.type === "pointerup");
      }

      // A second finger makes the gesture a pinch (zoom), not a drag.
      function onOtherPointerDown(ev: PointerEvent) {
        if (ev.pointerType === "touch" && ev.pointerId !== pointerId) {
          finish(ev, false);
        }
      }

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUpOrCancel);
      window.addEventListener("pointercancel", onUpOrCancel);
      window.addEventListener("pointerdown", onOtherPointerDown);
    },
    [
      clip,
      clipId,
      activeTool,
      interactionLocked,
      longPress,
      msPerPx,
      splitClipAtTime,
      updateClipDragPreview,
      commitClipDragPreview,
      cancelClipDragPreview,
      history,
      beginSlipDrag,
      beginSlideDrag
    ]
  );

  return { handleDragPointerDown, isDraggingRef };
}
