/**
 * TimelineScrollbar
 *
 * An always-visible horizontal scrollbar for the tracks area, CapCut-style:
 * a slim trough spanning the lanes with a draggable thumb whose size reflects
 * the visible fraction of the timeline. macOS overlay scrollbars hide
 * themselves, so this gives a persistent, mouse-friendly way to pan sideways.
 *
 * The DOM scroll position is the source of truth: dragging the thumb (or
 * clicking the trough) calls `onScrollTo`, which sets the lanes' scrollLeft;
 * that fires the lanes' onScroll, which updates `scrollLeftPx` and re-renders
 * the thumb. The thumb just visualizes and drives that one value.
 */

import React, { memo, useCallback, useRef } from "react";
import "../../styles/tracksOverlays.css";
import { useTranslation } from "react-i18next";
import { useTimelineUIStore } from "../../stores/TimelineUIStore.js";

export const TIMELINE_SCROLLBAR_HEIGHT_PX = 14;
const MIN_THUMB_PX = 28;

interface ScrollThumb {
  /** Width of the thumb in px. */
  thumbWidth: number;
  /** Left offset of the thumb within the trough, in px. */
  thumbLeft: number;
  /** Max scrollLeft (content − viewport), clamped to ≥ 0. */
  maxScroll: number;
  /** Distance the thumb can travel (trackWidth − thumbWidth). */
  thumbTravel: number;
  /** Whether there is anything to scroll. */
  scrollable: boolean;
}

/**
 * Pure geometry for the scrollbar thumb. `trackWidth` is the trough's pixel
 * width (equal to the viewport width by construction).
 */
export function computeScrollThumb(
  contentWidthPx: number,
  viewportWidthPx: number,
  scrollLeftPx: number,
  trackWidth: number
): ScrollThumb {
  const maxScroll = Math.max(0, contentWidthPx - viewportWidthPx);
  const scrollable = maxScroll > 0 && viewportWidthPx > 0 && trackWidth > 0;
  if (!scrollable) {
    return {
      thumbWidth: Math.max(0, trackWidth),
      thumbLeft: 0,
      maxScroll: 0,
      thumbTravel: 0,
      scrollable: false
    };
  }
  const ratio = Math.min(1, viewportWidthPx / contentWidthPx);
  const thumbWidth = Math.max(MIN_THUMB_PX, Math.round(trackWidth * ratio));
  const thumbTravel = Math.max(0, trackWidth - thumbWidth);
  const clampedScroll = Math.min(maxScroll, Math.max(0, scrollLeftPx));
  const thumbLeft =
    thumbTravel > 0 ? (clampedScroll / maxScroll) * thumbTravel : 0;
  return { thumbWidth, thumbLeft, maxScroll, thumbTravel, scrollable };
}

interface TimelineScrollbarProps {
  /** Total scrollable content width at the current zoom (px). */
  contentWidthPx: number;
  /** Visible viewport width of the lanes area (px). */
  viewportWidthPx: number;
  /** Left inset so the bar lines up with the lanes (track-header width). */
  leftInsetPx: number;
  /** Scroll the lanes to an absolute offset; the caller clamps via the DOM. */
  onScrollTo: (px: number) => void;
}

export const TimelineScrollbar: React.FC<TimelineScrollbarProps> = memo(
  ({ contentWidthPx, viewportWidthPx, leftInsetPx, onScrollTo }) => {
    const { t: tt } = useTranslation();
    // Subscribed here (rather than passed as a prop) so a pan frame only
    // re-renders this scrollbar, not the whole TracksRegion.
    const scrollLeftPx = useTimelineUIStore((s) => s.scrollLeftPx);
    const troughRef = useRef<HTMLDivElement>(null);
    const dragRef = useRef<{ startX: number; startScroll: number } | null>(null);

    const { thumbWidth, thumbLeft, maxScroll, thumbTravel, scrollable } =
      computeScrollThumb(
        contentWidthPx,
        viewportWidthPx,
        scrollLeftPx,
        viewportWidthPx
      );

    const handleThumbPointerDown = useCallback(
      (e: React.PointerEvent<HTMLDivElement>) => {
        if (!scrollable) return;
        e.preventDefault();
        e.stopPropagation();
        e.currentTarget.setPointerCapture(e.pointerId);
        dragRef.current = { startX: e.clientX, startScroll: scrollLeftPx };
      },
      [scrollable, scrollLeftPx]
    );

    const handleThumbPointerMove = useCallback(
      (e: React.PointerEvent<HTMLDivElement>) => {
        const drag = dragRef.current;
        if (!drag || thumbTravel <= 0) return;
        const deltaPx = e.clientX - drag.startX;
        const next = drag.startScroll + (deltaPx / thumbTravel) * maxScroll;
        onScrollTo(Math.min(maxScroll, Math.max(0, next)));
      },
      [thumbTravel, maxScroll, onScrollTo]
    );

    const handleThumbPointerUp = useCallback(
      (e: React.PointerEvent<HTMLDivElement>) => {
        dragRef.current = null;
        e.currentTarget.releasePointerCapture?.(e.pointerId);
      },
      []
    );

    // Click on the trough → jump so the thumb centers on the pointer.
    const handleTroughPointerDown = useCallback(
      (e: React.PointerEvent<HTMLDivElement>) => {
        if (!scrollable || !troughRef.current || thumbTravel <= 0) return;
        const rect = troughRef.current.getBoundingClientRect();
        const targetLeft = e.clientX - rect.left - thumbWidth / 2;
        const next = (targetLeft / thumbTravel) * maxScroll;
        onScrollTo(Math.min(maxScroll, Math.max(0, next)));
      },
      [scrollable, thumbWidth, thumbTravel, maxScroll, onScrollTo]
    );

    return (
      <div
        className="nt-timeline-scrollbar"
        style={{ paddingLeft: leftInsetPx }}
        data-testid="timeline-scrollbar"
      >
        <div
          ref={troughRef}
          className="nt-timeline-scrollbar-trough"
          onPointerDown={handleTroughPointerDown}
        >
          <div
            className="nt-timeline-scrollbar-thumb"
            data-scrollable={scrollable ? "true" : undefined}
            style={{ width: thumbWidth, left: thumbLeft }}
            onPointerDown={handleThumbPointerDown}
            onPointerMove={handleThumbPointerMove}
            onPointerUp={handleThumbPointerUp}
            onPointerCancel={handleThumbPointerUp}
            role="scrollbar"
            aria-orientation="horizontal"
            aria-label={tt("i18n-next73.scrollbar.horizontal")}
            aria-valuemin={0}
            aria-valuemax={Math.round(maxScroll)}
            aria-valuenow={Math.round(Math.min(maxScroll, Math.max(0, scrollLeftPx)))}
            data-testid="timeline-scrollbar-thumb"
          />
        </div>
      </div>
    );
  }
);

TimelineScrollbar.displayName = "TimelineScrollbar";
