import React, { memo, useCallback, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { CurvePoint } from "@nodetool-ai/timeline";

import {
  Caption,
  EditorButton,
  FlexColumn,
  FlexRow,
  ToggleGroup,
  ToggleOption
} from "@nodetool-ai/ui";
import { SPACING } from "@nodetool-ai/ui/tokens";
import { useBatchedGesture } from "../../hooks/useBatchedGesture.js";

type CurveChannel = "master" | "r" | "g" | "b";

interface CurveUpdate {
  channel: CurveChannel;
  points: CurvePoint[] | undefined;
}

export interface ToneCurveEditorProps {
  master: readonly CurvePoint[];
  r?: readonly CurvePoint[];
  g?: readonly CurvePoint[];
  b?: readonly CurvePoint[];
  onPatch: (patch: Record<string, unknown>) => void;
}

const VIEW_SIZE = 100;
const MIN_POINT_GAP = 0.005;
const IDENTITY_POINTS: readonly CurvePoint[] = [
  { x: 0, y: 0 },
  { x: 1, y: 1 }
];

const CHANNELS: ReadonlyArray<{
  value: CurveChannel;
}> = [
  { value: "master" },
  { value: "r" },
  { value: "g" },
  { value: "b" }
];

function clamp(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function editablePoints(
  points: readonly CurvePoint[] | undefined
): CurvePoint[] {
  if (!points || points.length < 2) {
    return IDENTITY_POINTS.map((point) => ({ ...point }));
  }
  const valid = points
    .filter((point) => Number.isFinite(point.x) && Number.isFinite(point.y))
    .map((point) => ({ x: clamp(point.x), y: clamp(point.y) }))
    .sort((a, b) => a.x - b.x);
  return valid.length < 2
    ? IDENTITY_POINTS.map((point) => ({ ...point }))
    : valid;
}

const ToneCurveEditorInner: React.FC<ToneCurveEditorProps> = ({
  master,
  r,
  g,
  b,
  onPatch
}) => {
  const { t } = useTranslation();
  const [channel, setChannel] = useState<CurveChannel>("master");
  const svgRef = useRef<SVGSVGElement | null>(null);
  const dragIndexRef = useRef<number | null>(null);
  const dragPointerRef = useRef<number | null>(null);
  const dragChangedRef = useRef(false);
  const draftPointsRef = useRef<CurvePoint[]>([]);
  const curves = { master, r, g, b };
  const points = editablePoints(curves[channel]);
  const channelLabels: Record<CurveChannel, string> = {
    master: t("pass3_31.timeline.toneCurve.channels.master"),
    r: t("pass3_31.timeline.toneCurve.channels.red"),
    g: t("pass3_31.timeline.toneCurve.channels.green"),
    b: t("pass3_31.timeline.toneCurve.channels.blue")
  };
  const channelLabel = channelLabels[channel];
  const curveColor =
    channel === "r"
      ? "var(--nt-color-error)"
      : channel === "g"
        ? "var(--nt-color-success)"
        : channel === "b"
          ? "var(--nt-color-info)"
          : "var(--nt-color-text)";

  const applyUpdate = useCallback(
    (update: CurveUpdate) => onPatch({ [update.channel]: update.points }),
    [onPatch]
  );
  const gesture = useBatchedGesture(applyUpdate);

  const eventPoint = useCallback(
    (clientX: number, clientY: number): CurvePoint => {
      const rect = svgRef.current?.getBoundingClientRect();
      if (!rect || rect.width === 0 || rect.height === 0) {
        return { x: 0, y: 0 };
      }
      return {
        x: clamp((clientX - rect.left) / rect.width),
        y: clamp(1 - (clientY - rect.top) / rect.height)
      };
    },
    []
  );

  const movePoint = useCallback(
    (
      source: readonly CurvePoint[],
      index: number,
      next: CurvePoint
    ): CurvePoint[] => {
      const lower = index === 0 ? 0 : source[index - 1].x + MIN_POINT_GAP;
      const upper =
        index === source.length - 1 ? 1 : source[index + 1].x - MIN_POINT_GAP;
      return source.map((point, pointIndex) =>
        pointIndex === index
          ? { x: Math.min(upper, Math.max(lower, next.x)), y: next.y }
          : point
      );
    },
    []
  );

  const handleSurfacePointerDown = useCallback(
    (event: React.PointerEvent<SVGRectElement>) => {
      if (event.button !== 0) {
        return;
      }
      const next = eventPoint(event.clientX, event.clientY);
      const existingIndex = points.findIndex(
        (point) => Math.abs(point.x - next.x) < MIN_POINT_GAP
      );
      const updated =
        existingIndex < 0
          ? [...points, next].sort((a, b) => a.x - b.x)
          : points.map((point, index) =>
              index === existingIndex ? { ...point, y: next.y } : point
            );
      onPatch({ [channel]: updated });
    },
    [channel, eventPoint, onPatch, points]
  );

  const handlePointPointerDown = useCallback(
    (event: React.PointerEvent<SVGCircleElement>, index: number) => {
      if (event.button !== 0) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      dragIndexRef.current = index;
      dragPointerRef.current = event.pointerId;
      dragChangedRef.current = false;
      draftPointsRef.current = points;
      svgRef.current?.setPointerCapture?.(event.pointerId);
      gesture.begin();
    },
    [gesture, points]
  );

  const handlePointerMove = useCallback(
    (event: React.PointerEvent<SVGSVGElement>) => {
      const index = dragIndexRef.current;
      if (index === null || dragPointerRef.current !== event.pointerId) {
        return;
      }
      const updated = movePoint(
        draftPointsRef.current,
        index,
        eventPoint(event.clientX, event.clientY)
      );
      draftPointsRef.current = updated;
      dragChangedRef.current = true;
      gesture.schedule({ channel, points: updated });
    },
    [channel, eventPoint, gesture, movePoint]
  );

  const finishDrag = useCallback(
    (event: React.PointerEvent<SVGSVGElement>) => {
      if (
        dragIndexRef.current === null ||
        dragPointerRef.current !== event.pointerId
      ) {
        return;
      }
      svgRef.current?.releasePointerCapture?.(event.pointerId);
      if (dragChangedRef.current) {
        gesture.commit({ channel, points: draftPointsRef.current });
      } else {
        gesture.cancel();
      }
      dragIndexRef.current = null;
      dragPointerRef.current = null;
    },
    [channel, gesture]
  );

  const cancelDrag = useCallback(
    (event: React.PointerEvent<SVGSVGElement>) => {
      if (dragPointerRef.current !== event.pointerId) {
        return;
      }
      gesture.cancel();
      dragIndexRef.current = null;
      dragPointerRef.current = null;
    },
    [gesture]
  );

  const removePoint = useCallback(
    (index: number) => {
      if (points.length <= 2) {
        return;
      }
      onPatch({
        [channel]: points.filter((_, pointIndex) => pointIndex !== index)
      });
    },
    [channel, onPatch, points]
  );

  const handlePointKeyDown = useCallback(
    (event: React.KeyboardEvent<SVGCircleElement>, index: number) => {
      if (event.key === "Delete" || event.key === "Backspace") {
        event.preventDefault();
        removePoint(index);
        return;
      }
      const step = event.shiftKey ? 0.05 : 0.01;
      const delta =
        event.key === "ArrowLeft"
          ? { x: -step, y: 0 }
          : event.key === "ArrowRight"
            ? { x: step, y: 0 }
            : event.key === "ArrowUp"
              ? { x: 0, y: step }
              : event.key === "ArrowDown"
                ? { x: 0, y: -step }
                : null;
      if (!delta) {
        return;
      }
      event.preventDefault();
      const point = points[index];
      onPatch({
        [channel]: movePoint(points, index, {
          x: clamp(point.x + delta.x),
          y: clamp(point.y + delta.y)
        })
      });
    },
    [channel, movePoint, onPatch, points, removePoint]
  );

  const reset = useCallback(() => {
    onPatch({
      [channel]:
        channel === "master"
          ? IDENTITY_POINTS.map((point) => ({ ...point }))
          : undefined
    });
  }, [channel, onPatch]);

  const path = points
    .map((point) => `${point.x * VIEW_SIZE},${(1 - point.y) * VIEW_SIZE}`)
    .join(" ");

  return (
    <FlexColumn gap={SPACING.md}>
      <FlexRow align="center" justify="space-between" gap={SPACING.md}>
        <ToggleGroup
          value={channel}
          exclusive
          quiet
          fullWidth
          aria-label={t("pass3_31.timeline.toneCurve.channelSelectorLabel")}
          onChange={(_event, value: CurveChannel | null) => {
            if (value) {
              setChannel(value);
            }
          }}
        >
          {CHANNELS.map((item) => (
            <ToggleOption key={item.value} value={item.value}>
              {channelLabels[item.value]}
            </ToggleOption>
          ))}
        </ToggleGroup>
        <EditorButton size="small" variant="text" onClick={reset}>
          {t("pass3_31.timeline.toneCurve.reset")}
        </EditorButton>
      </FlexRow>

      <svg
        ref={svgRef}
        className="nt-timeline-tone-curve-graph"
        viewBox={`0 0 ${VIEW_SIZE} ${VIEW_SIZE}`}
        role="group"
        aria-label={t("pass3_31.timeline.toneCurve.graphLabel", {
          channel: channelLabel
        })}
        onPointerMove={handlePointerMove}
        onPointerUp={finishDrag}
        onPointerCancel={cancelDrag}
      >
        <rect
          width={VIEW_SIZE}
          height={VIEW_SIZE}
          rx={2}
          fill="var(--nt-color-surface)"
          stroke="var(--nt-color-divider)"
          vectorEffect="non-scaling-stroke"
          onPointerDown={handleSurfacePointerDown}
        />
        {[25, 50, 75].map((position) => (
          <React.Fragment key={position}>
            <line
              x1={position}
              y1={0}
              x2={position}
              y2={VIEW_SIZE}
              stroke="var(--nt-color-divider)"
              strokeWidth={0.5}
              vectorEffect="non-scaling-stroke"
              pointerEvents="none"
            />
            <line
              x1={0}
              y1={position}
              x2={VIEW_SIZE}
              y2={position}
              stroke="var(--nt-color-divider)"
              strokeWidth={0.5}
              vectorEffect="non-scaling-stroke"
              pointerEvents="none"
            />
          </React.Fragment>
        ))}
        <line
          x1={0}
          y1={VIEW_SIZE}
          x2={VIEW_SIZE}
          y2={0}
          stroke="var(--nt-color-text-disabled)"
          strokeWidth={0.75}
          strokeDasharray="2 2"
          vectorEffect="non-scaling-stroke"
          pointerEvents="none"
        />
        <polyline
          points={path}
          fill="none"
          stroke={curveColor}
          strokeWidth={2}
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
          pointerEvents="none"
        />
        {points.map((point, index) => (
          <circle
            key={index}
            cx={point.x * VIEW_SIZE}
            cy={(1 - point.y) * VIEW_SIZE}
            r={3}
            fill="var(--nt-color-surface)"
            stroke={curveColor}
            strokeWidth={2}
            vectorEffect="non-scaling-stroke"
            role="button"
            tabIndex={0}
            aria-label={t("pass3_31.timeline.toneCurve.pointLabel", {
              channel: channelLabel,
              index: index + 1,
              input: point.x.toFixed(2),
              output: point.y.toFixed(2)
            })}
            onPointerDown={(event) => handlePointPointerDown(event, index)}
            onDoubleClick={() => removePoint(index)}
            onKeyDown={(event) => handlePointKeyDown(event, index)}
            className="nt-timeline-tone-curve-point"
          />
        ))}
      </svg>

      <Caption color="muted">
        {t("pass3_31.timeline.toneCurve.instructions")}
      </Caption>
    </FlexColumn>
  );
};

export const ToneCurveEditor = memo(ToneCurveEditorInner);
ToneCurveEditor.displayName = "ToneCurveEditor";
