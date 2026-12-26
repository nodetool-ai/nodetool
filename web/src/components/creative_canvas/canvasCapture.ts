/**
 * Draws the board as a picture for the agent. It reads the document, not the
 * DOM, so it can also show items outside the view. Geometry comes from
 * `layout.ts`, which the on-screen nodes use too: a circle must land on the
 * same pixels in both.
 *
 * The number tags are drawn last, at a fixed pixel size, beside the items.
 * Captures are for reading. No image model ever gets one.
 */

import { isCanvasItemHidden, type CreativeCanvasState } from "./CreativeCanvasStore";
import { computeStripLayout } from "./StoryboardStripNode";
import { sanitizeSvg } from "./SvgNodeView";
import { resolveShotInfo } from "./canvasRemarks";
import {
  absoluteRect,
  arrowGeometry,
  boundsOf,
  coverCrop,
  intersects,
  pictureRect,
  pinLine,
  type Rect,
  WORDS_HEIGHT,
  strokeWordsBox
} from "./layout";
import { getMediaUrl, loadImage } from "./mediaStore";
import { describeTake } from "./takes";
import type { CanvasItem, InkColor, InkItem, LinkedItem, SvgItem } from "./types";
import { useStoryboardStore } from "../../stores/storyboard/StoryboardStore";
import { assetLocator } from "../../utils/mediaRef";
import { resolveMediaUri } from "../../utils/resolveMediaUri";

export type CaptureState = Pick<
  CreativeCanvasState,
  "items" | "relationships" | "tags" | "selectedIds" | "frame"
> &
  Partial<Pick<CreativeCanvasState, "itemsById" | "hiddenParentIds">>;

const visibleItemsOf = (
  state: Pick<CaptureState, "items" | "itemsById" | "hiddenParentIds">
): CanvasItem[] => {
  const byId =
    state.itemsById ??
    Object.fromEntries(state.items.map((item) => [item.id, item]));
  const hiddenParentIds = state.hiddenParentIds ?? {};
  return state.items.filter(
    (item) => !isCanvasItemHidden(item, byId, hiddenParentIds)
  );
};

const INK: Record<InkColor, string> = {
  red: "#e5484d",
  amber: "#f59e0b",
  blue: "#3b82f6",
  white: "#ffffff",
  black: "#111111"
};

const DARK = {
  board: "#17181b",
  panel: "#232529",
  // eslint-disable-next-line design-tokens/color-tokens -- a bitmap cannot read CSS variables
  border: "#45484f",
  text: "#f2f2f3",
  muted: "#a9adb5"
};
const LIGHT: typeof DARK = {
  board: "#f5f5f6",
  panel: "#ffffff",
  // eslint-disable-next-line design-tokens/color-tokens -- a bitmap cannot read CSS variables
  border: "#c9ccd2",
  text: "#1b1c1f",
  muted: "#5d616a"
};
const NOTE = { fill: "#ffd977", text: "#1b1c1f" };
const PICKED = "#2fa66a";
const SELECTED = "#4aa3ff";
const TAG = { fill: "#ffe600", text: "#000000" };

const FONT = "Inter, sans-serif";
export const TAG_HEIGHT = 20;
/** Below this size on the picture an item is too small to need a name. */
const MIN_TAGGED_EDGE = 24;

export const Z_ORDER: Record<CanvasItem["type"], number> = {
  frame: 0,
  "storyboard-strip": 0,
  image: 1,
  svg: 1,
  linked: 1,
  "storyboard-shot": 1,
  take: 1,
  slot: 1,
  text: 2,
  note: 2,
  ink: 3
};

/* ----------------------------------------------------------------- tags */

export interface TagAnchor {
  id: string;
  tag: number;
  /** Top-left corner of the item in pixels of the picture or the screen. */
  x: number;
  y: number;
}

/**
 * Which items carry a number at this zoom, and where. Groups and selected
 * items always do; the rest only when they are large enough to point at.
 */
export const tagAnchors = (
  state: Pick<
    CaptureState,
    "items" | "itemsById" | "hiddenParentIds" | "relationships" | "tags" | "selectedIds"
  >,
  region: Rect,
  scale: number
): TagAnchor[] => {
  const visibleItems = visibleItemsOf(state);
  const selected = new Set(state.selectedIds);
  const byId = new Map(visibleItems.map((item) => [item.id, item]));
  const anchors: TagAnchor[] = [];
  const push = (id: string, x: number, y: number): void => {
    const tag = state.tags[id];
    if (tag !== undefined) {
      anchors.push({ id, tag, x: (x - region.x) * scale, y: (y - region.y) * scale });
    }
  };
  for (const item of visibleItems) {
    const rect = absoluteRect(item, visibleItems);
    if (!intersects(rect, region)) {
      continue;
    }
    if (item.type === "ink") {
      // Only strokes with words get a name; handwriting would bury the board.
      if (item.text) {
        // Level with the words, on the side away from the stroke: above them
        // it could cover the words of the next stroke.
        const words = strokeWordsBox(item, visibleItems);
        const tag = state.tags[item.id];
        if (tag !== undefined) {
          const left = (rect.x + words.x - region.x) * scale;
          const middle = (rect.y + words.y + words.height / 2 - region.y) * scale;
          anchors.push({
            id: item.id,
            tag,
            x:
              words.side === "left"
                ? left - String(tag).length * 9 - 14
                : left + words.width * scale + 2,
            y: middle + TAG_HEIGHT / 2 + 2
          });
        }
      }
      continue;
    }
    const large = Math.min(rect.width, rect.height) * scale >= MIN_TAGGED_EDGE;
    if (
      large ||
      selected.has(item.id) ||
      item.type === "frame" ||
      item.type === "storyboard-strip"
    ) {
      push(item.id, rect.x, rect.y);
    }
  }
  for (const rel of state.relationships) {
    const source = byId.get(rel.source);
    const target = byId.get(rel.target);
    if (rel.type !== "annotation" || !source || !target) {
      continue;
    }
    const { label } = arrowGeometry(
      absoluteRect(source, visibleItems),
      absoluteRect(target, visibleItems)
    );
    if (intersects({ ...label, width: 0, height: 0 }, region)) {
      push(rel.id, label.x, label.y - 10);
    }
  }
  return anchors;
};

const drawTags = (
  ctx: CanvasRenderingContext2D,
  anchors: TagAnchor[],
  size: { width: number; height: number }
): void => {
  ctx.font = `700 14px ${FONT}`;
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  const placed: Rect[] = [];
  for (const anchor of anchors) {
    const text = String(anchor.tag);
    const width = ctx.measureText(text).width + 10;
    // Outside the item, unless its corner is out of the picture.
    const box: Rect = {
      x: Math.min(Math.max(anchor.x, 0), size.width - width),
      y: Math.min(Math.max(anchor.y - TAG_HEIGHT - 2, 0), size.height - TAG_HEIGHT),
      width,
      height: TAG_HEIGHT
    };
    for (let i = 0; i < 6 && placed.some((other) => intersects(box, other)); i++) {
      box.x += width + 2;
    }
    placed.push(box);
    ctx.fillStyle = TAG.fill;
    ctx.fillRect(box.x, box.y, box.width, box.height);
    ctx.strokeStyle = TAG.text;
    ctx.lineWidth = 1;
    ctx.strokeRect(box.x + 0.5, box.y + 0.5, box.width - 1, box.height - 1);
    ctx.fillStyle = TAG.text;
    ctx.fillText(text, box.x + 5, box.y + TAG_HEIGHT / 2 + 1);
  }
};

/* --------------------------------------------------------------- pictures */

const linkedShot = (item: LinkedItem): { shotId: string } | null =>
  item.kind === "shot" && item.shotId ? { shotId: item.shotId } : null;

/** Whether an item is itself a picture the agent can look at closely. */
export const isPicture = (item: CanvasItem): boolean =>
  item.type === "image" ||
  item.type === "svg" ||
  item.type === "storyboard-shot" ||
  (item.type === "linked" &&
    (item.kind === "shot" ||
      (item.kind === "asset" && Boolean(item.contentType?.startsWith("image/")))));

/** Where a diagram sits in its card, below the title. */
const svgBox = (item: SvgItem): Rect => {
  const header = item.title ? 34 : 0;
  return {
    x: 8,
    y: header + 8,
    width: Math.max(1, item.width - 16),
    height: Math.max(1, item.height - header - 16)
  };
};

/** `sanitizeSvg` sizes the root in percent, which an `<img>` cannot use. */
const svgUrl = (item: SvgItem): string | null => {
  const clean = sanitizeSvg(item.svg);
  if (!clean) {
    return null;
  }
  const root = new DOMParser().parseFromString(clean, "image/svg+xml").documentElement;
  // The exact shape of its place, so the SVG letterboxes itself as on screen.
  const box = svgBox(item);
  root.setAttribute("width", String(box.width * 2));
  root.setAttribute("height", String(box.height * 2));
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(root))}`;
};

const pictureUrl = async (item: CanvasItem): Promise<string | null> => {
  if (item.type === "svg") {
    return svgUrl(item);
  }
  if (item.type === "image") {
    const local = item.mediaKey ? await getMediaUrl(item.mediaKey) : null;
    return local ?? (item.assetId ? resolveMediaUri(assetLocator(item.assetId)) : null);
  }
  if (item.type === "storyboard-shot" || (item.type === "linked" && linkedShot(item))) {
    const boardId = item.type === "linked" ? item.refId : item.storyboardId;
    const shot = item.type === "linked" ? linkedShot(item) : item;
    const board = useStoryboardStore.getState().boards[boardId];
    const locator = shot?.shotId
      ? resolveShotInfo(board, { shotId: shot.shotId }).locator
      : null;
    return locator ? resolveMediaUri(locator) : null;
  }
  return item.type === "linked" && isPicture(item)
    ? resolveMediaUri(assetLocator(item.refId))
    : null;
};

const loadPictures = async (items: CanvasItem[]): Promise<Map<string, HTMLImageElement>> => {
  const pictures = new Map<string, HTMLImageElement>();
  await Promise.all(
    items.filter(isPicture).map(async (item) => {
      try {
        const url = await pictureUrl(item);
        if (url) {
          pictures.set(item.id, await loadImage(url));
        }
      } catch (error) {
        // One missing picture must not cost the agent the rest of the board.
        console.warn("Canvas capture could not load a picture", item.id, error);
      }
    })
  );
  return pictures;
};

/* --------------------------------------------------------------- drawing */

const wrapText = (ctx: CanvasRenderingContext2D, text: string, width: number): string[] => {
  const lines: string[] = [];
  for (const paragraph of text.split("\n")) {
    let line = "";
    for (const word of paragraph.split(" ")) {
      const next = line ? `${line} ${word}` : word;
      if (line && ctx.measureText(next).width > width) {
        lines.push(line);
        line = word;
      } else {
        line = next;
      }
    }
    lines.push(line);
  }
  return lines;
};

interface TextStyle {
  size: number;
  color: string;
  weight?: number;
  maxLines?: number;
}

/** Wrapped text from its top-left corner. Returns the height it used. */
const drawText = (
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  width: number,
  { size, color, weight = 400, maxLines = Infinity }: TextStyle
): number => {
  ctx.font = `${weight} ${size}px ${FONT}`;
  ctx.fillStyle = color;
  ctx.textBaseline = "top";
  ctx.textAlign = "left";
  const lineHeight = size * 1.45;
  const lines = wrapText(ctx, text, width).slice(0, maxLines);
  lines.forEach((line, index) => {
    ctx.fillText(line, x, y + index * lineHeight + size * 0.2);
  });
  return lines.length * lineHeight;
};

const drawPanel = (
  ctx: CanvasRenderingContext2D,
  rect: Rect,
  fill: string,
  border?: string
): void => {
  ctx.beginPath();
  ctx.roundRect(rect.x, rect.y, rect.width, rect.height, 6);
  ctx.fillStyle = fill;
  ctx.fill();
  if (border) {
    ctx.strokeStyle = border;
    ctx.lineWidth = 1;
    ctx.stroke();
  }
};

/** A label on its own backing, centred on a point. */
const drawLabel = (
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  { color, fill, border }: { color: string; fill: string; border: string }
): void => {
  ctx.font = `500 14px ${FONT}`;
  const width = ctx.measureText(text).width + 12;
  const left = x - width / 2;
  drawPanel(ctx, { x: left, y: y - WORDS_HEIGHT / 2, width, height: WORDS_HEIGHT }, fill, border);
  ctx.fillStyle = color;
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  ctx.fillText(text, left + 6, y + 1);
};

const strokePoints = (
  ctx: CanvasRenderingContext2D,
  ink: InkItem,
  origin: { x: number; y: number }
): void => {
  if (ink.points.length < 2) {
    return;
  }
  ctx.strokeStyle = INK[ink.color ?? "red"];
  ctx.lineWidth = 4;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  ink.points.forEach(([px, py], index) => {
    if (index === 0) {
      ctx.moveTo(origin.x + px, origin.y + py);
    } else {
      ctx.lineTo(origin.x + px, origin.y + py);
    }
  });
  ctx.stroke();
};

const LINKED_LABEL: Record<LinkedItem["kind"], string> = {
  asset: "Asset",
  sketch: "Sketch",
  storyboard: "Storyboard",
  shot: "Shot",
  timeline: "Timeline",
  script: "Script",
  workflow: "Workflow",
  document: "Document",
  entity: "Reference"
};

const drawItem = (
  ctx: CanvasRenderingContext2D,
  state: CaptureState,
  item: CanvasItem,
  picture: HTMLImageElement | undefined
): void => {
  const colors = state.frame.dark ? DARK : LIGHT;
  const rect = absoluteRect(item, state.items);
  const status = "status" in item ? item.status : undefined;
  ctx.globalAlpha = status === "set_aside" ? 0.32 : 1;

  const drawPicture = (box: Rect): void => {
    ctx.save();
    ctx.beginPath();
    ctx.rect(box.x, box.y, box.width, box.height);
    ctx.clip();
    if (picture && picture.naturalWidth > 0) {
      const crop = coverCrop(
        { width: picture.naturalWidth, height: picture.naturalHeight },
        box
      );
      ctx.drawImage(
        picture,
        crop.x, crop.y, crop.width, crop.height,
        box.x, box.y, box.width, box.height
      );
    } else {
      ctx.fillStyle = colors.panel;
      ctx.fillRect(box.x, box.y, box.width, box.height);
      drawText(ctx, "No picture yet", box.x + 8, box.y + 8, box.width - 16, {
        size: 13, color: colors.muted, maxLines: 1
      });
    }
    ctx.restore();
  };

  const drawCaption = (): void => {
    const caption =
      item.type === "linked" ? item.title : "caption" in item ? item.caption : undefined;
    if (caption) {
      drawText(ctx, caption, rect.x, rect.y + rect.height + 6, rect.width, {
        size: 13, color: colors.muted, maxLines: 2
      });
    }
  };

  switch (item.type) {
    case "frame":
      drawPanel(ctx, rect, state.frame.dark ? "#1e2024" : "#ececee", colors.border);
      drawText(ctx, item.title || "Untitled group", rect.x + 16, rect.y + 12, rect.width - 32, {
        size: 15, color: colors.text, weight: 500, maxLines: 1
      });
      break;
    case "storyboard-strip": {
      const board = useStoryboardStore.getState().boards[item.storyboardId];
      drawPanel(ctx, rect, colors.panel, colors.border);
      drawText(ctx, board?.title || "Storyboard", rect.x + 12, rect.y + 11, rect.width - 24, {
        size: 15, color: colors.text, weight: 600, maxLines: 1
      });
      for (const scene of computeStripLayout(item, board).scenes) {
        const slug = scene.group.scene?.slugline;
        drawText(
          ctx,
          `Scene ${scene.sceneNumber}${slug ? ` · ${slug}` : ""}`,
          rect.x + 16,
          rect.y + scene.top + 8,
          rect.width - 32,
          { size: 13, color: colors.muted, weight: 500, maxLines: 1 }
        );
      }
      break;
    }
    case "image":
      drawPicture(rect);
      drawCaption();
      break;
    case "storyboard-shot": {
      const still = pictureRect(item);
      drawPanel(ctx, rect, colors.board, colors.border);
      drawPicture({ ...still, x: rect.x + still.x, y: rect.y + still.y });
      const board = useStoryboardStore.getState().boards[item.storyboardId];
      drawText(
        ctx,
        resolveShotInfo(board, item).label,
        rect.x + 6,
        rect.y + still.y + still.height + 5,
        rect.width - 12,
        { size: 12, color: colors.text, weight: 500, maxLines: 2 }
      );
      break;
    }
    case "take": {
      const board = useStoryboardStore.getState().boards[item.storyboardId];
      drawPanel(ctx, rect, colors.board, colors.border);
      drawText(ctx, describeTake(item, board), rect.x + 16, rect.y + 16, rect.width - 32, {
        size: 16, color: colors.text, weight: 500, maxLines: 12
      });
      break;
    }
    case "svg": {
      const box = svgBox(item);
      drawPanel(ctx, rect, colors.panel, colors.border);
      if (item.title) {
        drawText(ctx, item.title, rect.x + 8, rect.y + 7, rect.width - 16, {
          size: 13, color: colors.text, weight: 600, maxLines: 1
        });
      }
      if (picture) {
        ctx.drawImage(picture, rect.x + box.x, rect.y + box.y, box.width, box.height);
      }
      drawCaption();
      break;
    }
    case "text":
      drawText(ctx, item.content, rect.x, rect.y, rect.width, { size: 20, color: colors.text });
      break;
    case "note": {
      const own = item.createdBy === "agent";
      const parent = state.items.find((candidate) => candidate.id === item.parentId);
      const line = pinLine(item, parent);
      if (line) {
        ctx.strokeStyle = NOTE.fill;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(rect.x + line.from.x, rect.y + line.from.y);
        ctx.lineTo(rect.x + line.to.x, rect.y + line.to.y);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(rect.x + line.to.x, rect.y + line.to.y, 6, 0, Math.PI * 2);
        ctx.fillStyle = NOTE.fill;
        ctx.fill();
        ctx.strokeStyle = NOTE.text;
        ctx.stroke();
      }
      drawPanel(ctx, rect, own ? colors.panel : NOTE.fill, own ? SELECTED : undefined);
      drawText(ctx, item.content, rect.x + 12, rect.y + 12, rect.width - 24, {
        size: 15, color: own ? colors.text : NOTE.text
      });
      break;
    }
    case "slot":
      drawPanel(ctx, rect, colors.panel, colors.border);
      drawText(ctx, item.error ? "Failed" : "In progress", rect.x + 8, rect.y + 8, rect.width - 16, {
        size: 13, color: colors.muted
      });
      break;
    case "linked":
      if (isPicture(item) && picture) {
        drawPicture(rect);
        drawCaption();
        break;
      }
      drawPanel(ctx, rect, colors.panel, colors.border);
      drawText(ctx, LINKED_LABEL[item.kind], rect.x + 12, rect.y + 10, rect.width - 24, {
        size: 13, color: colors.muted
      });
      drawText(ctx, item.title ?? "", rect.x + 12, rect.y + 32, rect.width - 24, {
        size: 16, color: colors.text, weight: 600, maxLines: 3
      });
      break;
    case "ink":
      strokePoints(ctx, item, rect);
      if (item.text) {
        const words = strokeWordsBox(item, state.items);
        drawLabel(
          ctx,
          item.text,
          rect.x + words.x + words.width / 2,
          rect.y + words.y + words.height / 2,
          { color: colors.text, fill: colors.panel, border: INK[item.color ?? "red"] }
        );
      }
      break;
  }
  ctx.globalAlpha = 1;

  const outline =
    status === "picked" || status === "approved"
      ? PICKED
      : state.selectedIds.includes(item.id)
        ? SELECTED
        : null;
  if (outline && item.type !== "ink") {
    ctx.strokeStyle = outline;
    ctx.lineWidth = 3;
    ctx.strokeRect(rect.x - 4, rect.y - 4, rect.width + 8, rect.height + 8);
  }
};

const drawArrows = (ctx: CanvasRenderingContext2D, state: CaptureState): void => {
  const byId = new Map(state.items.map((item) => [item.id, item]));
  const colors = state.frame.dark ? DARK : LIGHT;
  for (const rel of state.relationships) {
    const source = byId.get(rel.source);
    const target = byId.get(rel.target);
    if (rel.type !== "annotation" || !source || !target) {
      continue;
    }
    const { start, control, end, label } = arrowGeometry(
      absoluteRect(source, state.items),
      absoluteRect(target, state.items)
    );
    ctx.strokeStyle = INK.red;
    ctx.fillStyle = INK.red;
    ctx.lineWidth = 3;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(start.x, start.y);
    ctx.quadraticCurveTo(control.x, control.y, end.x, end.y);
    ctx.stroke();
    const angle = Math.atan2(end.y - control.y, end.x - control.x);
    ctx.beginPath();
    ctx.moveTo(end.x + 4 * Math.cos(angle), end.y + 4 * Math.sin(angle));
    for (const side of [-1, 1]) {
      ctx.lineTo(
        end.x - 14 * Math.cos(angle + side * 0.45),
        end.y - 14 * Math.sin(angle + side * 0.45)
      );
    }
    ctx.closePath();
    ctx.fill();
    if (rel.label) {
      drawLabel(
        ctx,
        rel.label,
        label.x,
        label.y,
        { color: colors.text, fill: colors.panel, border: INK.red }
      );
    }
  }
};

/* ---------------------------------------------------------------- output */

export interface CaptureOptions {
  /** The part of the board to show, in board units. */
  region: Rect;
  /** Longest side of the picture in pixels. */
  maxEdge: number;
  /** Largest enlargement, so a small item is not blown up without gain. */
  maxScale?: number;
  tags?: boolean;
}

export const captureScale = ({ region, maxEdge, maxScale = 2 }: CaptureOptions): number =>
  Math.min(maxScale, maxEdge / Math.max(region.width, region.height, 1));

export const captureBoard = async (
  state: CaptureState,
  options: CaptureOptions
): Promise<HTMLCanvasElement> => {
  const { region, tags = true } = options;
  const scale = captureScale(options);
  const allVisible = visibleItemsOf(state);
  const visibleState: CaptureState = { ...state, items: allVisible };
  // Captions, labels and leader lines reach outside their item's rectangle.
  const visible = allVisible
    .filter((item) => intersects(absoluteRect(item, allVisible), region, 60) || item.type === "note")
    .sort((a, b) => Z_ORDER[a.type] - Z_ORDER[b.type]);
  const pictures = await loadPictures(visible);

  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(region.width * scale));
  canvas.height = Math.max(1, Math.round(region.height * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("Canvas 2D is unavailable.");
  }
  ctx.imageSmoothingQuality = "high";
  ctx.fillStyle = (state.frame.dark ? DARK : LIGHT).board;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.setTransform(scale, 0, 0, scale, -region.x * scale, -region.y * scale);
  for (const item of visible) {
    drawItem(ctx, visibleState, item, pictures.get(item.id));
  }
  drawArrows(ctx, visibleState);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  if (tags) {
    drawTags(ctx, tagAnchors(visibleState, region, scale), canvas);
  }
  return canvas;
};

/** The part of the board on screen, or null before the canvas is measured. */
export const visibleRegion = (
  state: Pick<CreativeCanvasState, "viewport" | "frame">
): Rect | null => {
  const { viewport, frame } = state;
  if (frame.width <= 0 || frame.height <= 0) {
    return null;
  }
  return {
    x: -viewport.x / viewport.zoom,
    y: -viewport.y / viewport.zoom,
    width: frame.width / viewport.zoom,
    height: frame.height / viewport.zoom
  };
};

/** One item with the ink on it, and room for its tag and caption. */
export const itemRegion = (
  state: Pick<CaptureState, "items" | "itemsById" | "hiddenParentIds">,
  item: CanvasItem
): Rect => {
  const allVisible = visibleItemsOf(state);
  const rects = [item, ...allVisible.filter((ink) => ink.type === "ink" && ink.parentId === item.id)]
    .map((entry) => absoluteRect(entry, allVisible));
  const bounds = boundsOf(rects) ?? absoluteRect(item, allVisible);
  const pad = Math.max(12, Math.max(bounds.width, bounds.height) * 0.06);
  return {
    x: bounds.x - pad,
    y: bounds.y - pad,
    width: bounds.width + pad * 2,
    height: bounds.height + pad * 2
  };
};

/** The whole board, or null when it is empty. */
export const boardRegion = (
  state: Pick<CaptureState, "items" | "itemsById" | "hiddenParentIds">
): Rect | null => {
  const visibleItems = visibleItemsOf(state);
  const bounds = boundsOf(visibleItems.map((item) => absoluteRect(item, visibleItems)));
  return bounds
    ? { x: bounds.x - 48, y: bounds.y - 48, width: bounds.width + 96, height: bounds.height + 96 }
    : null;
};

export const toJpeg = (canvas: HTMLCanvasElement): string => canvas.toDataURL("image/jpeg", 0.85);
