/**
 * The picture of the range editor: the clip, the marks on the paused frame, a
 * fixed frame waiting for approval, and the other version of the range while
 * before and after are compared.
 */

import React, { memo, useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ClipEditMark, VideoRef } from "@nodetool-ai/protocol";

import { Box, Caption, ResponsiveImage, TextInput, VideoPlayer } from "../../../components/ui_primitives";
import "./ClipStage.css";

export type MarkTool = "pen" | "note";

export interface ClipStageProps {
  clip: VideoRef;
  /** Width over height of the picture. */
  aspect: number;
  onElement: (element: HTMLVideoElement | null) => void;
  /** Another video laid over the clip, e.g. the result of an edit. */
  overlayAssetId?: string | null;
  onOverlayElement: (element: HTMLVideoElement | null) => void;
  /** A still laid over the clip, e.g. the fixed frame. */
  stillAssetId?: string | null;
  marks: readonly ClipEditMark[];
  tool: MarkTool | null;
  onStroke: (points: [number, number][]) => void;
  onNote: (x: number, y: number, text: string) => void;
}

/** A stroke shorter than this is a click. */
const MIN_POINTS = 2;

const pointIn = (
  event: React.PointerEvent<Element>
): [number, number] => {
  const box = event.currentTarget.getBoundingClientRect();
  const share = (value: number, size: number): number =>
    size > 0 ? Math.max(0, Math.min(1, value / size)) : 0;
  return [
    share(event.clientX - box.left, box.width),
    share(event.clientY - box.top, box.height)
  ];
};

const path = (points: readonly [number, number][]): string =>
  points.map(([x, y], i) => `${i === 0 ? "M" : "L"}${x} ${y}`).join(" ");

const ClipStageInner: React.FC<ClipStageProps> = ({
  clip,
  aspect,
  onElement,
  overlayAssetId,
  onOverlayElement,
  stillAssetId,
  marks,
  tool,
  onStroke,
  onNote
}) => {
  const { t } = useTranslation();
  const [stroke, setStroke] = useState<[number, number][] | null>(null);
  const [note, setNote] = useState<{
    x: number;
    y: number;
    text: string;
  } | null>(null);

  const commitNote = useCallback(() => {
    if (note?.text.trim()) {
      onNote(note.x, note.y, note.text.trim());
    }
    setNote(null);
  }, [note, onNote]);

  return (
    <Box
      data-testid="clip-stage"
      className="nt-clip-stage-frame"
      style={{
        aspectRatio: String(aspect),
        // Tall pictures are bounded by height, so the controls stay in view.
        maxWidth: `calc(56vh * ${aspect})`
      }}
    >
      <VideoPlayer
        locator={clip}
        bare
        elementRef={onElement}
        label={t("storyboardClipEdit.playerLabel")}
      />
      {overlayAssetId && (
        <Box className="nt-clip-stage-fill" data-testid="clip-compare-overlay">
          <VideoPlayer
            locator={`asset://${overlayAssetId}`}
            bare
            muted
            elementRef={onOverlayElement}
            label={t("storyboardClipEdit.compareLabel")}
          />
        </Box>
      )}
      {stillAssetId && (
        <Box className="nt-clip-stage-fill nt-clip-stage-still">
          <ResponsiveImage
            locator={`asset://${stillAssetId}`}
            alt={t("storyboardClipEdit.frameProposed")}
            fit="contain"
            className="nt-web-clip-stage-78e26d-sx-1"
          />
        </Box>
      )}
      <Box
        data-testid="clip-mark-layer"
        className="nt-clip-stage-fill nt-clip-stage-mark-layer"
        data-tool={tool ? "true" : undefined}
        onPointerDown={(event: React.PointerEvent) => {
          if (tool === "pen") {
            event.currentTarget.setPointerCapture?.(event.pointerId);
            setStroke([pointIn(event)]);
          } else if (tool === "note") {
            const [x, y] = pointIn(event);
            setNote((current) => current ?? { x, y, text: "" });
          }
        }}
        onPointerMove={(event: React.PointerEvent) => {
          if (stroke) {
            const point = pointIn(event);
            setStroke((current) => current && [...current, point]);
          }
        }}
        onPointerUp={() => {
          if (stroke && stroke.length >= MIN_POINTS) {
            onStroke(stroke);
          }
          setStroke(null);
        }}
      >
        <svg
          width="100%"
          height="100%"
          viewBox="0 0 1 1"
          preserveAspectRatio="none"
          aria-hidden
          focusable="false"
        >
          {[
            ...marks.flatMap((mark) =>
              mark.kind === "stroke" ? [mark.points] : []
            ),
            ...(stroke ? [stroke] : [])
          ].map((points, index) => (
            <path
              key={index}
              d={path(points)}
              fill="none"
              stroke="currentColor"
              strokeWidth={4}
              strokeLinecap="round"
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
            />
          ))}
        </svg>
        {marks.map((mark, index) =>
          mark.kind === "note" ? (
            <Box
              key={index}
              style={{ left: `${mark.x * 100}%`, top: `${mark.y * 100}%` }}
              className="nt-web-clip-stage-78e26d-sx-2"
            >
              <Caption color="inherit">{mark.text}</Caption>
            </Box>
          ) : null
        )}
        {note && (
          <Box
            style={{
              left: `${Math.min(note.x, 0.6) * 100}%`,
              top: `${Math.min(note.y, 0.85) * 100}%`
            }}
            className="nt-web-clip-stage-78e26d-sx-3"
            onPointerDown={(event: React.PointerEvent) =>
              event.stopPropagation()
            }
          >
            <TextInput
              autoFocus
              size="small"
              fullWidth
              value={note.text}
              placeholder={t("storyboardClipEdit.notePlaceholder")}
              label={t("storyboardClipEdit.notePlaceholder")}
              hideLabel
              onChange={(event) =>
                setNote({ ...note, text: event.target.value })
              }
              onBlur={commitNote}
              onKeyDown={(event: React.KeyboardEvent) => {
                if (event.key === "Enter") {
                  commitNote();
                } else if (event.key === "Escape") {
                  event.stopPropagation();
                  setNote(null);
                }
              }}
            />
          </Box>
        )}
      </Box>
    </Box>
  );
};

export const ClipStage = memo(ClipStageInner);
