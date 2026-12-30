/**
 * The pure parts of the range editor: times on the timeline, the range handles
 * and the marked picture of the paused frame.
 */

import type { ClipEditMark, ClipShotWindow } from "@nodetool-ai/protocol";

/** Shorter ranges are a slip of the pointer. */
export const MIN_RANGE_SECONDS = 0.2;
/** A dragged handle this close to a shot edge lands on it. */
const SNAP_SECONDS = 0.15;
export const STEP_SECONDS = 0.1;
export const BIG_STEP_SECONDS = 1;

export interface TimeRange {
  start: number;
  end: number;
}

export const shotEdges = (windows: readonly ClipShotWindow[]): number[] =>
  [
    ...new Set(windows.flatMap((w) => [w.start_seconds, w.end_seconds]))
  ].sort((a, b) => a - b);

export const snapToEdges = (
  seconds: number,
  edges: readonly number[],
  reach: number = SNAP_SECONDS
): number =>
  edges.find((edge) => Math.abs(edge - seconds) <= reach) ?? seconds;

/** The range with one handle moved. The handles never cross or leave the clip. */
export const moveRangeHandle = (
  range: TimeRange,
  handle: "start" | "end",
  seconds: number,
  clipSeconds: number
): TimeRange => {
  const length = Math.min(MIN_RANGE_SECONDS, clipSeconds);
  return handle === "start"
    ? {
        start: Math.max(0, Math.min(seconds, range.end - length)),
        end: range.end
      }
    : {
        start: range.start,
        end: Math.min(clipSeconds, Math.max(seconds, range.start + length))
      };
};

/** Where an arrow, Home, End or Page key takes a handle, or null. */
export const handleKeyTarget = (
  key: string,
  shiftKey: boolean,
  seconds: number,
  edges: readonly number[],
  clipSeconds: number
): number | null => {
  const step = shiftKey ? BIG_STEP_SECONDS : STEP_SECONDS;
  switch (key) {
    case "ArrowLeft":
    case "ArrowDown":
      return seconds - step;
    case "ArrowRight":
    case "ArrowUp":
      return seconds + step;
    case "Home":
      return 0;
    case "End":
      return clipSeconds;
    case "PageDown":
      return [...edges].reverse().find((edge) => edge < seconds - 0.001) ?? 0;
    case "PageUp":
      return edges.find((edge) => edge > seconds + 0.001) ?? clipSeconds;
    default:
      return null;
  }
};

export const formatSeconds = (seconds: number, locale: string): string =>
  new Intl.NumberFormat(locale, {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1
  }).format(Math.max(0, seconds));

/** The widest side of the marked picture a language model is sent. */
const MARKED_MAX_SIDE = 1280;

/**
 * The paused frame with the marks drawn on it, as a data URL. It goes to the
 * language model that writes the instruction and nowhere else.
 */
export const markedFrameDataUrl = async (
  frame: Blob,
  marks: readonly ClipEditMark[],
  color: string
): Promise<string> => {
  const bitmap = await createImageBitmap(frame);
  const scale = Math.min(
    1,
    MARKED_MAX_SIDE / Math.max(bitmap.width, bitmap.height)
  );
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const context = canvas.getContext("2d");
  if (!context) {
    throw new Error("The browser has no 2D canvas");
  }
  const { width, height } = canvas;
  context.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();
  context.strokeStyle = color;
  context.fillStyle = color;
  context.lineWidth = Math.max(3, width / 200);
  context.lineCap = "round";
  context.lineJoin = "round";
  context.font = `600 ${Math.max(16, Math.round(width / 40))}px sans-serif`;
  for (const mark of marks) {
    if (mark.kind === "note") {
      context.fillText(mark.text, mark.x * width, mark.y * height);
      continue;
    }
    context.beginPath();
    mark.points.forEach(([x, y], index) => {
      if (index === 0) {
        context.moveTo(x * width, y * height);
      } else {
        context.lineTo(x * width, y * height);
      }
    });
    context.stroke();
  }
  return canvas.toDataURL("image/jpeg", 0.85);
};
