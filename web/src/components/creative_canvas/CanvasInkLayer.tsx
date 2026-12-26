/**
 * Pen and arrow input. Ink attaches to the image or note under the stroke and
 * moves with it, and words typed right after a stroke belong to it. An arrow connects two items; released over empty space it
 * ends in a new note. Neither ever approves, deletes or generates anything.
 */

import { memo, useRef } from "react";
import { useReactFlow, useViewport } from "@xyflow/react";
import { useTheme } from "@mui/material/styles";

import {
  isCanvasItemHidden,
  useCreativeCanvas,
  useCreativeCanvasStoreApi,
  type CreativeCanvasState
} from "./CreativeCanvasStore";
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

const visibleItemsOf = (
  state: Pick<CreativeCanvasState, "items" | "itemsById" | "hiddenParentIds">
): CanvasItem[] =>
  state.items.filter(
    (item) => !isCanvasItemHidden(item, state.itemsById, state.hiddenParentIds)
  );

/** Smallest visible non-ink item under a flow point; frames only when nothing else. */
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

/**
 * Active drawing surface mounted only when pen or arrow tool is selected.
 * Mutates the preview SVG path/line directly via refs during pointermove so
 * 120Hz pen input never triggers React re-renders mid-stroke.
 */
const CanvasInkOverlay = ({ tool }: { tool: "pen" | "arrow" }): React.ReactElement => {
  const theme = useTheme();
  const store = useCreativeCanvasStoreApi();
  const { screenToFlowPosition, flowToScreenPosition } = useReactFlow();
  const { x: vx, y: vy, zoom } = useViewport();
  const layerRef = useRef<HTMLDivElement>(null);
  const pathRef = useRef<SVGPathElement>(null);
  const lineRef = useRef<SVGLineElement>(null);
  const strokeRef = useRef<[number, number][] | null>(null);
  const arrowRef = useRef<{ from: string; start: [number, number]; end: [number, number] } | null>(null);

  const toFlow = (event: React.PointerEvent): [number, number] => {
    const p = screenToFlowPosition({ x: event.clientX, y: event.clientY });
    return [p.x, p.y];
  };
  const toScreen = ([x, y]: [number, number]): [number, number] => [x * zoom + vx, y * zoom + vy];

  const clearPreview = (): void => {
    pathRef.current?.setAttribute("d", "");
    if (lineRef.current) {
      lineRef.current.style.display = "none";
    }
  };

  const onPointerDown = (event: React.PointerEvent): void => {
    if (event.button !== 0) {
      return;
    }
    (event.target as Element).setPointerCapture(event.pointerId);
    const point = toFlow(event);
    if (tool === "pen") {
      strokeRef.current = [point];
      if (pathRef.current) {
        pathRef.current.setAttribute("stroke-width", String(INK_WIDTH * zoom));
        pathRef.current.setAttribute("d", inkPath([toScreen(point)]));
      }
      return;
    }
    const items = visibleItemsOf(store.getState());
    const from = hitTest(items, point[0], point[1], ARROW_ENDS);
    if (from) {
      arrowRef.current = { from: from.id, start: point, end: point };
      if (lineRef.current) {
        const [sx, sy] = toScreen(point);
        lineRef.current.setAttribute("x1", String(sx));
        lineRef.current.setAttribute("y1", String(sy));
        lineRef.current.setAttribute("x2", String(sx));
        lineRef.current.setAttribute("y2", String(sy));
        lineRef.current.style.display = "";
      }
    }
  };

  const onPointerMove = (event: React.PointerEvent): void => {
    const stroke = strokeRef.current;
    if (stroke) {
      const point = toFlow(event);
      const last = stroke[stroke.length - 1];
      if (Math.hypot(point[0] - last[0], point[1] - last[1]) * zoom > 2) {
        stroke.push(point);
        pathRef.current?.setAttribute("d", inkPath(stroke.map(toScreen)));
      }
      return;
    }
    const arrow = arrowRef.current;
    if (arrow) {
      const end = toFlow(event);
      arrow.end = end;
      if (lineRef.current) {
        const [ex, ey] = toScreen(end);
        lineRef.current.setAttribute("x2", String(ex));
        lineRef.current.setAttribute("y2", String(ey));
      }
    }
  };

  const finishStroke = (points: [number, number][], pointerType: string): void => {
    if (points.length < 2) {
      return;
    }
    const state = store.getState();
    const visibleItems = visibleItemsOf(state);
    const xs = points.map((p) => p[0]);
    const ys = points.map((p) => p[1]);
    const minX = Math.min(...xs);
    const minY = Math.min(...ys);
    const width = Math.max(1, Math.max(...xs) - minX);
    const height = Math.max(1, Math.max(...ys) - minY);
    const take = hitTest(visibleItems, minX + width / 2, minY + height / 2, [...MARKABLE, "take"]);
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
    const parent = hitTest(visibleItems, minX + width / 2, minY + height / 2, MARKABLE);
    const parentRect = parent ? absoluteRect(parent, visibleItems) : null;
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

  const finishArrow = (current: { from: string; start: [number, number]; end: [number, number] }): void => {
    const state = store.getState();
    const [ex, ey] = current.end;
    if (Math.hypot(ex - current.start[0], ey - current.start[1]) < 12) {
      return;
    }
    const target = hitTest(visibleItemsOf(state), ex, ey, ARROW_ENDS);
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
    if (strokeRef.current) {
      const points = strokeRef.current;
      strokeRef.current = null;
      clearPreview();
      finishStroke(points, event.pointerType);
    }
    if (arrowRef.current) {
      const current = arrowRef.current;
      arrowRef.current = null;
      clearPreview();
      finishArrow(current);
    }
  };

  return (
    <Box
      ref={layerRef}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={() => {
        strokeRef.current = null;
        arrowRef.current = null;
        clearPreview();
      }}
      sx={{
        position: "absolute",
        inset: 0,
        zIndex: Z_INDEX.dropdown,
        cursor: "crosshair",
        touchAction: "none"
      }}
    >
      <svg width="100%" height="100%" style={{ display: "block", overflow: "visible" }}>
        <path
          ref={pathRef}
          d=""
          fill="none"
          stroke={theme.vars.palette.error.main}
          strokeWidth={INK_WIDTH * zoom}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <line
          ref={lineRef}
          style={{ display: "none" }}
          stroke={theme.vars.palette.error.main}
          strokeWidth={3}
          strokeLinecap="round"
          strokeDasharray="6 6"
        />
      </svg>
    </Box>
  );
};

export const CanvasInkLayer = memo((): React.ReactElement | null => {
  const tool = useCreativeCanvas((state) => state.tool);
  if (tool !== "pen" && tool !== "arrow") {
    return null;
  }
  return <CanvasInkOverlay tool={tool} />;
});
CanvasInkLayer.displayName = "CanvasInkLayer";
