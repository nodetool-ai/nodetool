/**
 * Pen and arrow input. Ink attaches to the image or note under the stroke and
 * moves with it, and words typed right after a stroke belong to it. An arrow connects two items; released over empty space it
 * ends in a new note. Neither ever approves, deletes or generates anything.
 */

import { useRef, useState } from "react";
import { useReactFlow, useViewport } from "@xyflow/react";
import { useTheme } from "@mui/material/styles";

import { useCreativeCanvas, useCreativeCanvasStoreApi } from "./CreativeCanvasStore";
import { INK_WIDTH, inkPath } from "./CanvasNodes";
import { absoluteRect, newId, type Rect } from "./layout";
import { persistStoryboard } from "./StoryboardStripNode";
import { strokeOnTake } from "./takes";
import type { CanvasItem, InkItem, NoteItem } from "./types";
import { Box, Z_INDEX } from "../ui_primitives";

const MARKABLE: CanvasItem["type"][] = [
  "image",
  "svg",
  "linked",
  "storyboard-shot",
  "note",
  "slot"
];
const ARROW_ENDS: CanvasItem["type"][] = [...MARKABLE, "text", "frame"];

const pointIn = (rect: Rect, x: number, y: number): boolean =>
  x >= rect.x && x <= rect.x + rect.width && y >= rect.y && y <= rect.y + rect.height;

/** Smallest non-ink item under a flow point; frames only when nothing else. */
const hitTest = (
  items: CanvasItem[],
  x: number,
  y: number,
  types: CanvasItem["type"][]
): CanvasItem | undefined =>
  items
    .filter((item) => types.includes(item.type) && pointIn(absoluteRect(item, items), x, y))
    .sort((a, b) => {
      const aContainer = a.type === "frame" || a.type === "storyboard-strip";
      const bContainer = b.type === "frame" || b.type === "storyboard-strip";
      if (aContainer !== bContainer) {
        return aContainer ? 1 : -1;
      }
      return a.width * a.height - b.width * b.height;
    })[0];

export const CanvasInkLayer = (): React.ReactElement | null => {
  const theme = useTheme();
  const store = useCreativeCanvasStoreApi();
  const tool = useCreativeCanvas((state) => state.tool);
  const { screenToFlowPosition, flowToScreenPosition } = useReactFlow();
  const { x: vx, y: vy, zoom } = useViewport();
  const layerRef = useRef<HTMLDivElement>(null);
  const [stroke, setStroke] = useState<[number, number][] | null>(null);
  const [arrow, setArrow] = useState<{ from: string; start: [number, number]; end: [number, number] } | null>(null);

  if (tool !== "pen" && tool !== "arrow") {
    return null;
  }

  const toFlow = (event: React.PointerEvent): [number, number] => {
    const p = screenToFlowPosition({ x: event.clientX, y: event.clientY });
    return [p.x, p.y];
  };
  const toScreen = ([x, y]: [number, number]): [number, number] => [x * zoom + vx, y * zoom + vy];

  const onPointerDown = (event: React.PointerEvent): void => {
    if (event.button !== 0) {
      return;
    }
    (event.target as Element).setPointerCapture(event.pointerId);
    const point = toFlow(event);
    if (tool === "pen") {
      setStroke([point]);
      return;
    }
    const items = store.getState().items;
    const from = hitTest(items, point[0], point[1], ARROW_ENDS);
    if (from) {
      setArrow({ from: from.id, start: point, end: point });
    }
  };

  const onPointerMove = (event: React.PointerEvent): void => {
    if (stroke) {
      const point = toFlow(event);
      const last = stroke[stroke.length - 1];
      if (Math.hypot(point[0] - last[0], point[1] - last[1]) * zoom > 2) {
        setStroke([...stroke, point]);
      }
    } else if (arrow) {
      setArrow({ ...arrow, end: toFlow(event) });
    }
  };

  const finishStroke = (points: [number, number][], pointerType: string): void => {
    if (points.length < 2) {
      return;
    }
    const state = store.getState();
    const xs = points.map((p) => p[0]);
    const ys = points.map((p) => p[1]);
    const minX = Math.min(...xs);
    const minY = Math.min(...ys);
    const width = Math.max(1, Math.max(...xs) - minX);
    const height = Math.max(1, Math.max(...ys) - minY);
    const take = hitTest(state.items, minX + width / 2, minY + height / 2, [...MARKABLE, "take"]);
    if (take?.type === "take") {
      const noteId = strokeOnTake(
        take,
        points.map(([x, y]): [number, number] => {
          const p = flowToScreenPosition({ x, y });
          return [p.x, p.y];
        })
      );
      if (noteId) {
        void persistStoryboard(take.storyboardId);
        // This layer lies over the card's own controls. Its pen stays on for
        // more strokes.
        state.setTool("select");
        if (pointerType !== "touch") {
          state.setEditing(noteId);
        }
      }
      // Loose ink would stay behind when the take moves or plays on.
      return;
    }
    const parent = hitTest(state.items, minX + width / 2, minY + height / 2, MARKABLE);
    const parentRect = parent ? absoluteRect(parent, state.items) : null;
    const ink: InkItem = {
      id: newId(),
      type: "ink",
      x: parentRect ? minX - parentRect.x : minX,
      y: parentRect ? minY - parentRect.y : minY,
      width,
      height,
      parentId: parent?.id,
      points: points.map(([x, y]) => [x - minX, y - minY]),
      createdBy: "user"
    };
    state.addItems([ink]);
    // Keys typed now are the words of this stroke. A finger has no keyboard
    // ready, and opening one after every stroke would cover the picture.
    if (pointerType !== "touch") {
      state.setEditing(ink.id);
    }
  };

  const finishArrow = (current: NonNullable<typeof arrow>): void => {
    const state = store.getState();
    const [ex, ey] = current.end;
    if (Math.hypot(ex - current.start[0], ey - current.start[1]) < 12) {
      return;
    }
    const target = hitTest(state.items, ex, ey, ARROW_ENDS);
    if (target && target.id !== current.from) {
      state.addRelationship({ id: newId(), source: current.from, target: target.id, type: "annotation" });
      return;
    }
    if (!target) {
      const note: NoteItem = {
        id: newId(),
        type: "note",
        x: ex - 110,
        y: ey - 20,
        width: 220,
        height: 100,
        content: "",
        createdBy: "user"
      };
      state.addItems([note], [{ id: newId(), source: current.from, target: note.id, type: "annotation" }]);
      state.setTool("select");
      state.setSelection([note.id]);
      state.setEditing(note.id);
    }
  };

  const onPointerUp = (event: React.PointerEvent): void => {
    if (stroke) {
      finishStroke(stroke, event.pointerType);
      setStroke(null);
    }
    if (arrow) {
      finishArrow(arrow);
      setArrow(null);
    }
  };

  const offset = toScreen;

  return (
    <Box
      ref={layerRef}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      sx={{
        position: "absolute",
        inset: 0,
        zIndex: Z_INDEX.dropdown,
        cursor: "crosshair",
        touchAction: "none"
      }}
    >
      <svg width="100%" height="100%" style={{ display: "block", overflow: "visible" }}>
        {stroke && (
          <path
            d={inkPath(stroke.map(offset))}
            fill="none"
            stroke={theme.vars.palette.error.main}
            strokeWidth={INK_WIDTH * zoom}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        )}
        {arrow && (
          <line
            x1={offset(arrow.start)[0]}
            y1={offset(arrow.start)[1]}
            x2={offset(arrow.end)[0]}
            y2={offset(arrow.end)[1]}
            stroke={theme.vars.palette.error.main}
            strokeWidth={3}
            strokeLinecap="round"
            strokeDasharray="6 6"
          />
        )}
      </svg>
    </Box>
  );
};
