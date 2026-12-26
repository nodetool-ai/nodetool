/**
 * The timeline under the player: the shot windows of the clip as segments, the
 * playhead, and the one range an edit changes. Both ends of the range drag and
 * take the keyboard, and they snap to shot edges.
 */

import React, { memo, useCallback, useRef } from "react";
import { useTranslation } from "react-i18next";
import type { ClipShotWindow } from "@nodetool-ai/protocol";

import {
  Box,
  Caption,
  BORDER_RADIUS,
  CONTROL,
  SPACING,
  Z_INDEX
} from "../../ui_primitives";
import {
  formatSeconds,
  handleKeyTarget,
  moveRangeHandle,
  shotEdges,
  snapToEdges,
  type TimeRange
} from "./clipEditView";

export interface ClipTimelineProps {
  clipSeconds: number;
  windows: readonly (ClipShotWindow & { number: number })[];
  range: TimeRange | null;
  playheadSeconds: number;
  /** A kept or rendering edit's range is shown but cannot move. */
  rangeLocked?: boolean;
  onSeek: (seconds: number) => void;
  onRangeChange: (range: TimeRange) => void;
}

const percent = (seconds: number, clipSeconds: number): string =>
  `${clipSeconds > 0 ? (seconds / clipSeconds) * 100 : 0}%`;

const trackSx = {
  position: "relative",
  height: CONTROL.height.lg,
  borderRadius: BORDER_RADIUS.md,
  bgcolor: "c_overlay_subtle",
  cursor: "pointer",
  touchAction: "none",
  userSelect: "none"
} as const;

const segmentSx = {
  position: "absolute",
  top: 0,
  bottom: 0,
  overflow: "hidden",
  borderRight: 1,
  borderColor: "divider",
  display: "flex",
  alignItems: "center",
  px: SPACING.sm,
  whiteSpace: "nowrap"
} as const;

const rangeSx = {
  position: "absolute",
  top: 0,
  bottom: 0,
  border: 2,
  borderColor: "warning.main",
  borderRadius: BORDER_RADIUS.sm,
  bgcolor: "rgb(var(--palette-warning-mainChannel) / 0.18)",
  pointerEvents: "none",
  zIndex: Z_INDEX.raised
} as const;

const handleSx = {
  position: "absolute",
  top: 0,
  bottom: 0,
  width: CONTROL.height.sm,
  transform: "translateX(-50%)",
  display: "flex",
  justifyContent: "center",
  cursor: "ew-resize",
  zIndex: Z_INDEX.raised + 1,
  "&::after": {
    content: '""',
    width: SPACING.sm,
    borderRadius: BORDER_RADIUS.sm,
    bgcolor: "warning.main"
  },
  "&:focus-visible": {
    outline: 2,
    outlineStyle: "solid",
    outlineColor: "primary.main",
    borderRadius: BORDER_RADIUS.sm
  }
} as const;

const playheadSx = {
  position: "absolute",
  top: 0,
  bottom: 0,
  width: "2px",
  transform: "translateX(-50%)",
  bgcolor: "text.primary",
  pointerEvents: "none",
  zIndex: Z_INDEX.raised + 2
} as const;

const ClipTimelineInner: React.FC<ClipTimelineProps> = ({
  clipSeconds,
  windows,
  range,
  playheadSeconds,
  rangeLocked = false,
  onSeek,
  onRangeChange
}) => {
  const { t, i18n } = useTranslation();
  const trackRef = useRef<HTMLDivElement>(null);
  const dragging = useRef<"start" | "end" | "seek" | null>(null);
  const edges = shotEdges(windows);

  const secondsAt = useCallback(
    (clientX: number): number => {
      const box = trackRef.current?.getBoundingClientRect();
      if (!box || box.width === 0) {
        return 0;
      }
      const share = (clientX - box.left) / box.width;
      return Math.max(0, Math.min(1, share)) * clipSeconds;
    },
    [clipSeconds]
  );

  const drag = useCallback(
    (clientX: number) => {
      const seconds = secondsAt(clientX);
      if (dragging.current === "seek") {
        onSeek(seconds);
        return;
      }
      if (!dragging.current || !range) {
        return;
      }
      const next = moveRangeHandle(
        range,
        dragging.current,
        snapToEdges(seconds, edges),
        clipSeconds
      );
      onRangeChange(next);
      onSeek(dragging.current === "start" ? next.start : next.end);
    },
    [secondsAt, range, edges, clipSeconds, onSeek, onRangeChange]
  );

  const handlePointerDown = useCallback(
    (event: React.PointerEvent<HTMLElement>) => {
      const handle = (event.target as HTMLElement).dataset.handle;
      dragging.current =
        handle === "start" || handle === "end" ? handle : "seek";
      event.currentTarget.setPointerCapture?.(event.pointerId);
      drag(event.clientX);
    },
    [drag]
  );

  const handleKey = (
    handle: "start" | "end",
    event: React.KeyboardEvent
  ): void => {
    if (!range) {
      return;
    }
    const target = handleKeyTarget(
      event.key,
      event.shiftKey,
      range[handle],
      edges,
      clipSeconds
    );
    if (target === null) {
      return;
    }
    event.preventDefault();
    const next = moveRangeHandle(range, handle, target, clipSeconds);
    onRangeChange(next);
    onSeek(next[handle]);
  };

  const seconds = (value: number): string =>
    t("storyboardClipEdit.seconds", {
      value: formatSeconds(value, i18n.language)
    });

  return (
    <Box>
      <Box
        ref={trackRef}
        sx={trackSx}
        // Time runs left to right in every language, like the player's own bar.
        dir="ltr"
        role="group"
        aria-label={t("storyboardClipEdit.timeline")}
        onPointerDown={handlePointerDown}
        onPointerMove={(event: React.PointerEvent) => {
          if (dragging.current) {
            drag(event.clientX);
          }
        }}
        onPointerUp={() => {
          dragging.current = null;
        }}
        onPointerCancel={() => {
          dragging.current = null;
        }}
      >
        {windows.map((window) => (
          <Box
            key={window.shot_id}
            data-testid="clip-shot-segment"
            sx={{
              ...segmentSx,
              left: percent(window.start_seconds, clipSeconds),
              width: percent(
                window.end_seconds - window.start_seconds,
                clipSeconds
              )
            }}
          >
            <Caption color="secondary" noWrap>
              {t("storyboardClipEdit.shotSegment", { number: window.number })}
            </Caption>
          </Box>
        ))}
        {range && (
          <>
            <Box
              sx={{
                ...rangeSx,
                left: percent(range.start, clipSeconds),
                width: percent(range.end - range.start, clipSeconds)
              }}
            />
            {!rangeLocked &&
              (["start", "end"] as const).map((handle) => (
                <Box
                  key={handle}
                  data-handle={handle}
                  role="slider"
                  tabIndex={0}
                  aria-label={t(
                    handle === "start"
                      ? "storyboardClipEdit.rangeStart"
                      : "storyboardClipEdit.rangeEnd"
                  )}
                  aria-valuemin={0}
                  aria-valuemax={Number(clipSeconds.toFixed(2))}
                  aria-valuenow={Number(range[handle].toFixed(2))}
                  aria-valuetext={seconds(range[handle])}
                  onKeyDown={(event: React.KeyboardEvent) =>
                    handleKey(handle, event)
                  }
                  sx={{
                    ...handleSx,
                    left: percent(range[handle], clipSeconds)
                  }}
                />
              ))}
          </>
        )}
        <Box
          aria-hidden
          sx={{
            ...playheadSx,
            left: percent(playheadSeconds, clipSeconds)
          }}
        />
      </Box>
      <Caption color="secondary" data-testid="clip-range-label">
        {range
          ? t("storyboardClipEdit.rangeLabel", {
              start: seconds(range.start),
              end: seconds(range.end)
            })
          : t("storyboardClipEdit.rangeFollows")}
      </Caption>
    </Box>
  );
};

export const ClipTimeline = memo(ClipTimelineInner);
