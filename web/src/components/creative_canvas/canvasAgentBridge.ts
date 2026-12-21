/**
 * The agent's access to an open creative canvas. Each open board registers a
 * handler under its id; the `ui_canvas_*` frontend tools look it up and call
 * the same store commands the toolbar and keyboard use.
 */

import type { StoreApi } from "zustand";
import { isFullResourceId, isShortResourceId, shortResourceId } from "@nodetool-ai/protocol";

import type { CreativeCanvasState } from "./CreativeCanvasStore";
import { containingFrame, groupItems } from "./commands";
import { runGeneration } from "./generation";
import {
  FRAME_HEADER,
  FRAME_PADDING,
  GRID_GAP,
  absoluteRect,
  boundsOf,
  contains,
  estimateTextHeight,
  fitSize,
  newId,
  placeGroupBeside,
  placeItemBeside,
  type Rect
} from "./layout";
import { getMedia, getMediaUrl, loadImage, putMediaWithUrl } from "./mediaStore";
import { sanitizeSvg } from "./SvgNodeView";
import {
  REFERENCE_ROLES,
  type CanvasItem,
  type CanvasRelationship,
  type DecisionStatus,
  type FrameItem,
  type GenerationInput,
  type ImageItem,
  type InkColor,
  type InkItem,
  type LinkedItem,
  type LinkedResourceKind,
  type NoteItem,
  type ReferenceRole,
  type StoryboardShotItem,
  type StoryboardStripItem,
  type SvgItem,
  type TextItem
} from "./types";
import { createAgentHandlerRegistry } from "../../lib/tools/agentHandlerRegistry";
import { sceneOrder } from "../../lib/storyboard/sceneOrder";
import { useAssetStore } from "../../stores/AssetStore";
import { useStoryboardStore } from "../../stores/storyboard/StoryboardStore";
import { resolveMediaUri } from "../../utils/resolveMediaUri";
import { assetLocator } from "../../utils/mediaRef";

export interface CanvasPlacement {
  /** Items to place next to. Defaults to the selection, then the viewport. */
  beside?: string[];
  direction?: "right" | "below";
}

export type CanvasDrawShape =
  | { type: "circle"; cx: number; cy: number; rx: number; ry?: number }
  | { type: "rect"; x: number; y: number; width: number; height: number }
  | { type: "arrow"; x1: number; y1: number; x2: number; y2: number }
  | { type: "path"; points: [number, number][] };

export interface CanvasCardInput {
  title?: string;
  content: string;
  kind?: "note" | "text";
}

export interface CanvasAgentHandler {
  getState: (scope: "selection" | "all") => CanvasStateSnapshot;
  viewItems: (itemIds: string[]) => Promise<{ dataUrl: string; order: string[] }>;
  exportItems: (itemIds: string[]) => Promise<{ item_id: string; asset_id: string }[]>;
  addImages: (args: {
    images: { image: string; caption?: string }[];
    placement?: CanvasPlacement;
    title?: string;
    derivedFrom?: { item_id: string; role?: string }[];
  }) => Promise<{ item_ids: string[]; frame_id: string | null }>;
  addSvg: (args: {
    svg: string;
    title?: string;
    caption?: string;
    width?: number;
    height?: number;
    placement?: CanvasPlacement;
  }) => string;
  draw: (args: {
    targetId?: string;
    shape: CanvasDrawShape;
    color?: InkColor;
    label?: string;
  }) => { ink_ids: string[]; note_id?: string; arrow_id?: string };
  addCards: (args: {
    cards: CanvasCardInput[];
    title?: string;
    columns?: number;
    cardWidth?: number;
    placement?: CanvasPlacement;
  }) => { item_ids: string[]; frame_id: string | null };
  addText: (args: { content: string; kind: "text" | "note"; placement?: CanvasPlacement }) => string;
  annotate: (args: { target: string; text: string }) => { note_id: string; arrow_id: string };
  connect: (args: { source: string; target: string; label?: string }) => string;
  setDecision: (args: { itemIds: string[]; status: DecisionStatus; reason?: string }) => string[];
  group: (args: { itemIds: string[]; title?: string }) => string;
  simulate: (args: { prompt: string; inputs: GenerationInput[]; count: number }) => {
    request_id: string;
    frame_id: string;
    slot_ids: string[];
  };
  focus: (itemIds: string[]) => void;
  removeItems: (itemIds: string[]) => string[];
}

interface SceneSummary {
  scene_id: string | null;
  scene_number: number;
  slugline?: string;
  lighting?: string;
  collapsed?: boolean;
  shots: Array<{
    id: string;
    index: number;
    title?: string;
    action?: string;
    keyframe_asset_id?: string;
  }>;
}

interface ItemSummary {
  id: string;
  type: CanvasItem["type"];
  x: number;
  y: number;
  width: number;
  height: number;
  created_by: CanvasItem["createdBy"];
  caption?: string;
  content?: string;
  title?: string;
  status?: DecisionStatus;
  reason?: string;
  frame_id?: string;
  attached_to?: string;
  asset_id?: string;
  used_in_shot?: { storyboard_id: string; shot_id: string; scene_id?: string };
  linked_kind?: LinkedResourceKind;
  ref_id?: string;
  shot_id?: string;
  content_type?: string;
  storyboard_id?: string;
  scene_id?: string;
  strip_id?: string;
  focus_shot_id?: string;
  slug?: string;
  action?: string;
  scene_slugline?: string;
  scene_lighting?: string;
  scenes?: SceneSummary[];
  ink_marks?: number;
  color?: InkColor;
  pending?: boolean;
  error?: string;
}

export interface CanvasStateSnapshot {
  canvas_id: string;
  title: string;
  scope: "selection" | "all";
  selection: string[];
  items: ItemSummary[];
  arrows: { id: string; source: string; target: string; label?: string }[];
  history: { source: string; target: string; role?: string }[];
  requests: { id: string; prompt: string; inputs: GenerationInput[]; frame_id: string; result_ids: string[] }[];
  note: string;
}

const handlers = createAgentHandlerRegistry<CanvasAgentHandler>();

export const setCanvasAgentHandler = (id: string, handler: CanvasAgentHandler | null): void => {
  handlers.set(id, handler);
};

export const getCanvasAgentHandler = (id: string): CanvasAgentHandler => {
  const handler = handlers.get(id);
  if (!handler) {
    const open = [...handlers.keys()];
    throw new Error(
      `No creative canvas "${id}" is open. ` +
        (open.length > 0 ? `Open canvases: ${open.join(", ")}.` : "No canvas is open in this browser.")
    );
  }
  return handler;
};

const round = (n: number): number => Math.round(n);

const summarizeStoryboardStrip = (
  item: StoryboardStripItem,
  summary: ItemSummary
): void => {
  summary.storyboard_id = item.storyboardId;
  summary.scene_id = item.sceneId;
  summary.focus_shot_id = item.focusShotId;
  const board = useStoryboardStore.getState().boards[item.storyboardId];
  if (!board) {
    return;
  }
  summary.title = board.title || undefined;
  const collapsed = new Set(item.collapsedSceneIds ?? []);
  const groups = sceneOrder(board.shots, board.screenplay?.scenes);
  summary.scenes = groups
    .map((group, idx) => ({ group, sceneNumber: idx + 1 }))
    .filter(({ group }) => !item.sceneId || group.sceneId === item.sceneId)
    .map(({ group, sceneNumber }) => ({
      scene_id: group.sceneId,
      scene_number: sceneNumber,
      slugline: group.scene?.slugline || undefined,
      lighting: group.scene?.lighting || undefined,
      collapsed: collapsed.has(group.sceneId ?? "__unscened__") || undefined,
      shots: group.shots.map((shot) => ({
        id: shot.id,
        index: shot.index,
        title: shot.slug || undefined,
        action: shot.action || undefined,
        keyframe_asset_id: shot.keyframe?.asset_id ?? undefined
      }))
    }));
};

const summarizeStoryboardShot = (
  state: CreativeCanvasState,
  item: StoryboardShotItem,
  summary: ItemSummary
): void => {
  summary.storyboard_id = item.storyboardId;
  summary.shot_id = item.shotId;
  summary.scene_id = item.sceneId;
  summary.strip_id = item.stripId;
  summary.status = item.status;
  summary.reason = item.reason;
  summary.ink_marks =
    state.items.filter((c) => c.type === "ink" && c.parentId === item.id).length || undefined;
  const board = useStoryboardStore.getState().boards[item.storyboardId];
  if (!board) {
    return;
  }
  const shot = board.shots.find((candidate) => candidate.id === item.shotId);
  if (shot) {
    summary.slug = shot.slug || undefined;
    summary.action = shot.action || undefined;
    summary.asset_id = shot.keyframe?.asset_id ?? undefined;
    const sceneId = shot.scene_id ?? item.sceneId;
    const scene = sceneId
      ? board.screenplay?.scenes?.find((candidate) => candidate.id === sceneId)
      : undefined;
    if (scene) {
      summary.scene_slugline = scene.slugline || undefined;
      summary.scene_lighting = scene.lighting || undefined;
    }
  }
};

const NEARBY_STRIP_DISTANCE = 600;

const rectDistance = (a: Rect, b: Rect): number => {
  const dx = Math.max(0, a.x - (b.x + b.width), b.x - (a.x + a.width));
  const dy = Math.max(0, a.y - (b.y + b.height), b.y - (a.y + a.height));
  return Math.hypot(dx, dy);
};

const summarize = (state: CreativeCanvasState, item: CanvasItem): ItemSummary => {
  const rect = absoluteRect(item, state.items);
  const summary: ItemSummary = {
    id: item.id,
    type: item.type,
    x: round(rect.x),
    y: round(rect.y),
    width: round(rect.width),
    height: round(rect.height),
    created_by: item.createdBy
  };
  const frame = containingFrame(state, item.id);
  if (frame) {
    summary.frame_id = frame.id;
  }
  switch (item.type) {
    case "image":
      summary.caption = item.caption;
      summary.status = item.status;
      summary.reason = item.reason;
      summary.asset_id = item.assetId;
      if (item.usedInShot) {
        summary.used_in_shot = {
          storyboard_id: item.usedInShot.storyboardId,
          shot_id: item.usedInShot.shotId,
          scene_id: item.usedInShot.sceneId
        };
      }
      summary.ink_marks = state.items.filter((c) => c.type === "ink" && c.parentId === item.id).length || undefined;
      break;
    case "svg":
      summary.title = item.title;
      summary.caption = item.caption;
      summary.status = item.status;
      summary.reason = item.reason;
      summary.ink_marks =
        state.items.filter((c) => c.type === "ink" && c.parentId === item.id).length || undefined;
      break;
    case "text":
    case "note":
      summary.content = item.content;
      break;
    case "frame":
      summary.title = item.title;
      break;
    case "ink":
      summary.attached_to = item.parentId;
      summary.color = item.color;
      break;
    case "slot":
      summary.pending = !item.error;
      summary.error = item.error;
      break;
    case "linked":
      summary.linked_kind = item.kind;
      summary.ref_id = item.refId;
      summary.shot_id = item.shotId;
      summary.title = item.title;
      summary.content_type = item.contentType;
      summary.status = item.status;
      summary.reason = item.reason;
      if (item.kind === "asset" || item.kind === "document") {
        summary.asset_id = item.refId;
      }
      summary.ink_marks = state.items.filter((c) => c.type === "ink" && c.parentId === item.id).length || undefined;
      break;
    case "storyboard-strip":
      summarizeStoryboardStrip(item, summary);
      break;
    case "storyboard-shot":
      summarizeStoryboardShot(state, item, summary);
      break;
  }
  return summary;
};

/** Resolve a full item id or a unique 12-character short prefix. */
const findItem = (state: CreativeCanvasState, id: string): CanvasItem | undefined => {
  const exact = state.items.find((candidate) => candidate.id === id);
  if (exact) {
    return exact;
  }
  if (!isShortResourceId(id)) {
    return undefined;
  }
  const matches = state.items.filter(
    (candidate) => isFullResourceId(candidate.id) && shortResourceId(candidate.id) === id
  );
  if (matches.length > 1) {
    throw new Error(
      `Item id prefix "${id}" matches ${matches.length} items (${matches.map((m) => m.id).join(", ")}). Pass the full id.`
    );
  }
  return matches[0];
};

const requireItem = (state: CreativeCanvasState, id: string): CanvasItem => {
  const item = findItem(state, id);
  if (!item) {
    throw new Error(`No item "${id}" on this canvas. Call ui_canvas_get_state for the current ids.`);
  }
  return item;
};

const requireImage = (state: CreativeCanvasState, id: string): ImageItem => {
  const item = requireItem(state, id);
  if (item.type !== "image") {
    throw new Error(`Item "${id}" is a ${item.type}, not an image.`);
  }
  return item;
};

const requireDecidable = (
  state: CreativeCanvasState,
  id: string
): ImageItem | SvgItem | StoryboardShotItem => {
  const item = requireItem(state, id);
  if (item.type !== "image" && item.type !== "svg" && item.type !== "storyboard-shot") {
    throw new Error(`Item "${id}" is a ${item.type}, not an image, svg, or storyboard shot.`);
  }
  return item;
};

const INK_HEX: Record<InkColor, string> = {
  red: "#e5484d",
  amber: "#f59e0b",
  blue: "#3b82f6",
  white: "#ffffff",
  black: "#111111"
};

const CIRCLE_SEGMENTS = 36;

const shapeToStrokes = (
  shape: CanvasDrawShape,
  targetSize?: { width: number; height: number }
): [number, number][][] => {
  const w = targetSize?.width ?? 1;
  const h = targetSize?.height ?? 1;
  const canNormalize = Boolean(targetSize);

  switch (shape.type) {
    case "circle": {
      const ryIn = shape.ry ?? shape.rx;
      const normalized =
        canNormalize &&
        Math.abs(shape.cx) <= 1 &&
        Math.abs(shape.cy) <= 1 &&
        Math.abs(shape.rx) <= 1 &&
        Math.abs(ryIn) <= 1;
      const cx = normalized ? shape.cx * w : shape.cx;
      const cy = normalized ? shape.cy * h : shape.cy;
      const rx = normalized ? shape.rx * w : shape.rx;
      const ry =
        shape.ry === undefined
          ? rx
          : normalized
            ? shape.ry * h
            : shape.ry;
      const pts: [number, number][] = [];
      for (let i = 0; i <= CIRCLE_SEGMENTS; i++) {
        const angle = (i / CIRCLE_SEGMENTS) * Math.PI * 2;
        pts.push([cx + rx * Math.cos(angle), cy + ry * Math.sin(angle)]);
      }
      return [pts];
    }
    case "rect": {
      const normalized =
        canNormalize &&
        Math.abs(shape.x) <= 1 &&
        Math.abs(shape.y) <= 1 &&
        shape.width <= 1 &&
        shape.height <= 1;
      const x = normalized ? shape.x * w : shape.x;
      const y = normalized ? shape.y * h : shape.y;
      const rw = normalized ? shape.width * w : shape.width;
      const rh = normalized ? shape.height * h : shape.height;
      return [
        [
          [x, y],
          [x + rw / 2, y],
          [x + rw, y],
          [x + rw, y + rh / 2],
          [x + rw, y + rh],
          [x + rw / 2, y + rh],
          [x, y + rh],
          [x, y + rh / 2],
          [x, y]
        ]
      ];
    }
    case "arrow": {
      const normalized =
        canNormalize &&
        Math.abs(shape.x1) <= 1 &&
        Math.abs(shape.y1) <= 1 &&
        Math.abs(shape.x2) <= 1 &&
        Math.abs(shape.y2) <= 1;
      const x1 = normalized ? shape.x1 * w : shape.x1;
      const y1 = normalized ? shape.y1 * h : shape.y1;
      const x2 = normalized ? shape.x2 * w : shape.x2;
      const y2 = normalized ? shape.y2 * h : shape.y2;
      const len = Math.hypot(x2 - x1, y2 - y1);
      const angle = Math.atan2(y2 - y1, x2 - x1);
      const headLen = Math.max(10, Math.min(24, len * 0.25));
      const spread = Math.PI / 6;
      const left: [number, number] = [
        x2 - headLen * Math.cos(angle - spread),
        y2 - headLen * Math.sin(angle - spread)
      ];
      const right: [number, number] = [
        x2 - headLen * Math.cos(angle + spread),
        y2 - headLen * Math.sin(angle + spread)
      ];
      return [
        [
          [x1, y1],
          [x2, y2]
        ],
        [left, [x2, y2], right]
      ];
    }
    case "path": {
      if (shape.points.length < 2) {
        throw new Error("Path shape requires at least 2 points.");
      }
      const normalized =
        canNormalize &&
        shape.points.every(([px, py]) => Math.abs(px) <= 1 && Math.abs(py) <= 1);
      const pts: [number, number][] = normalized
        ? shape.points.map(([px, py]) => [px * w, py * h])
        : shape.points.map(([px, py]) => [px, py]);
      return [pts];
    }
  }
};

/** Draw an image, linked image, or storyboard shot with its attached ink. */
const renderItemWithInk = async (
  state: CreativeCanvasState,
  item: ImageItem | LinkedItem | StoryboardShotItem,
  ctx: CanvasRenderingContext2D,
  box: Rect
): Promise<void> => {
  let url: string | null = null;
  if (item.type === "image") {
    url =
      (await getMediaUrl(item.mediaKey)) ??
      (item.assetId ? await resolveMediaUri(assetLocator(item.assetId)) : null);
  } else if (item.type === "linked") {
    url = await resolveMediaUri(assetLocator(item.refId));
  } else {
    const shot = useStoryboardStore
      .getState()
      .boards[item.storyboardId]?.shots.find((candidate) => candidate.id === item.shotId);
    const locator = shot?.keyframe?.asset_id
      ? assetLocator(shot.keyframe.asset_id)
      : shot?.keyframe?.uri;
    url = locator ? await resolveMediaUri(locator) : null;
  }
  if (!url) {
    return;
  }
  const img = await loadImage(url);
  ctx.drawImage(img, box.x, box.y, box.width, box.height);
  const sx = box.width / item.width;
  const sy = box.height / item.height;
  ctx.lineWidth = Math.max(2, 4 * sx);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  for (const ink of state.items) {
    if (ink.type !== "ink" || ink.parentId !== item.id || ink.points.length < 2) {
      continue;
    }
    ctx.strokeStyle = INK_HEX[ink.color ?? "red"];
    ctx.beginPath();
    ink.points.forEach(([px, py], index) => {
      const x = box.x + (ink.x + px) * sx;
      const y = box.y + (ink.y + py) * sy;
      if (index === 0) {
        ctx.moveTo(x, y);
      } else {
        ctx.lineTo(x, y);
      }
    });
    ctx.stroke();
  }
};

const MAX_VIEW_ITEMS = 6;
const SHEET_CELL = 384;

export const createCanvasAgentHandler = (
  store: StoreApi<CreativeCanvasState>,
  view: { fitToItems: (ids: string[]) => void; viewportCenter: () => { x: number; y: number } }
): CanvasAgentHandler => {
  const anchorFor = (placement: CanvasPlacement | undefined): Rect => {
    const state = store.getState();
    const ids = placement?.beside?.length ? placement.beside : state.selectedIds;
    const rects = ids
      .map((id) => findItem(state, id))
      .filter((item): item is CanvasItem => Boolean(item))
      .map((item) => absoluteRect(item, state.items));
    const bounds = boundsOf(rects);
    if (bounds) {
      return bounds;
    }
    const center = view.viewportCenter();
    return { x: center.x - 160, y: center.y - 120, width: 0, height: 0 };
  };

  const loadIntoCanvas = async (image: string): Promise<{ mediaKey: string; width: number; height: number; assetId?: string }> => {
    const assetMatch = /^(?:asset:\/\/)?([0-9a-f]{32}|[0-9a-f]{12})(?:\.[a-z0-9]+)?$/i.exec(image);
    const locator = assetMatch ? `asset://${assetMatch[1]}` : image;
    const url = await resolveMediaUri(locator);
    if (!url) {
      throw new Error(`Could not resolve image "${image}". Pass an asset id, asset:// locator or http(s) URL.`);
    }
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`Fetching "${image}" failed with HTTP ${response.status}.`);
    }
    const blob = await response.blob();
    const mediaKey = newId();
    const objectUrl = await putMediaWithUrl(mediaKey, blob);
    const img = await loadImage(objectUrl);
    return { mediaKey, width: img.width, height: img.height, assetId: assetMatch?.[1] };
  };

  return {
    getState: (scope) => {
      const state = store.getState();
      const selected = new Set(state.selectedIds);
      let items = state.items;
      if (scope === "selection" && selected.size > 0) {
        // The selection, the ink on it, the frames that hold it, and any
        // linked or spatially nearby storyboard strips for scene context.
        const frames = new Set(
          state.selectedIds.map((id) => containingFrame(state, id)?.id).filter(Boolean)
        );
        const linkedStoryboardIds = new Set<string>();
        const selectedRects: Rect[] = [];
        for (const candidate of state.items) {
          if (!selected.has(candidate.id)) {
            continue;
          }
          selectedRects.push(absoluteRect(candidate, state.items));
          if (candidate.type === "image" && candidate.usedInShot) {
            linkedStoryboardIds.add(candidate.usedInShot.storyboardId);
          } else if (candidate.type === "storyboard-shot") {
            linkedStoryboardIds.add(candidate.storyboardId);
          } else if (
            candidate.type === "linked" &&
            (candidate.kind === "storyboard" || candidate.kind === "shot")
          ) {
            linkedStoryboardIds.add(candidate.refId);
          }
        }
        const selectionBounds = boundsOf(selectedRects);
        const relConnected = new Set<string>();
        for (const rel of state.relationships) {
          if (selected.has(rel.source)) {
            relConnected.add(rel.target);
          }
          if (selected.has(rel.target)) {
            relConnected.add(rel.source);
          }
        }
        items = state.items.filter(
          (item) =>
            selected.has(item.id) ||
            (item.parentId !== undefined && selected.has(item.parentId)) ||
            frames.has(item.id) ||
            (item.type === "storyboard-strip" &&
              (linkedStoryboardIds.has(item.storyboardId) ||
                relConnected.has(item.id) ||
                (selectionBounds !== null &&
                  rectDistance(selectionBounds, absoluteRect(item, state.items)) <=
                    NEARBY_STRIP_DISTANCE)))
        );
      }
      const ids = new Set(items.map((item) => item.id));
      const relevant = (rel: CanvasRelationship): boolean =>
        scope === "all" || ids.has(rel.source) || ids.has(rel.target);
      return {
        canvas_id: state.id,
        title: state.title,
        scope: scope === "selection" && selected.size === 0 ? "all" : scope,
        selection: state.selectedIds,
        items: items.map((item) => summarize(state, item)),
        arrows: state.relationships
          .filter((rel) => rel.type === "annotation" && relevant(rel))
          .map(({ id, source, target, label }) => ({ id, source, target, label })),
        history: state.relationships
          .filter((rel) => rel.type === "derived_from" && relevant(rel))
          .map(({ source, target, label }) => ({ source, target, role: label })),
        requests: state.requests
          .filter((request) => scope === "all" || request.slotIds.some((id) => ids.has(id)) || ids.has(request.frameId))
          .map((request) => ({
            id: request.id,
            prompt: request.prompt,
            inputs: request.inputs,
            frame_id: request.frameId,
            result_ids: request.slotIds
          })),
        note:
          "Positions are board units, for reading layout only. Ink items are the user's hand-drawn marks on the image they are attached to; view the image to see them. Arrows are the user's annotations: they never run anything."
      };
    },

    viewItems: async (itemIds) => {
      const state = store.getState();
      const seen = new Set<string>();
      const images: Array<ImageItem | LinkedItem | StoryboardShotItem> = [];
      const isViewableLinked = (item: CanvasItem): item is LinkedItem =>
        item.type === "linked" && item.kind === "asset" && Boolean(item.contentType?.startsWith("image/"));
      const isViewable = (item: CanvasItem): item is ImageItem | LinkedItem | StoryboardShotItem =>
        item.type === "image" || item.type === "storyboard-shot" || isViewableLinked(item);
      const addImage = (img: ImageItem | LinkedItem | StoryboardShotItem): void => {
        if (!seen.has(img.id) && images.length < MAX_VIEW_ITEMS) {
          seen.add(img.id);
          images.push(img);
        }
      };
      for (const rawId of itemIds) {
        const item = requireItem(state, rawId);
        if (isViewable(item)) {
          addImage(item);
        } else if (item.type === "ink" && item.parentId) {
          const parent = findItem(state, item.parentId);
          if (parent && isViewable(parent)) {
            addImage(parent);
          }
        } else if (item.type === "frame") {
          for (const candidate of state.items) {
            if (isViewable(candidate) && contains(item, absoluteRect(candidate, state.items))) {
              addImage(candidate);
            }
          }
        }
      }
      if (images.length === 0) {
        throw new Error("Pass at least one image item id (or an ink mark / frame containing images).");
      }
      const columns = Math.min(images.length, 3);
      const rows = Math.ceil(images.length / columns);
      const label = 28;
      const canvas = document.createElement("canvas");
      canvas.width = columns * SHEET_CELL;
      canvas.height = rows * (SHEET_CELL + label);
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        throw new Error("Canvas 2D is unavailable.");
      }
      ctx.fillStyle = "#111";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      for (const [index, image] of images.entries()) {
        const col = index % columns;
        const row = Math.floor(index / columns);
        const size = fitSize(image.width, image.height, SHEET_CELL - 8);
        const box = {
          x: col * SHEET_CELL + (SHEET_CELL - size.width) / 2,
          y: row * (SHEET_CELL + label) + label + (SHEET_CELL - size.height) / 2,
          width: size.width,
          height: size.height
        };
        await renderItemWithInk(state, image, ctx, box);
        ctx.fillStyle = "#fff";
        ctx.font = "600 16px Inter, sans-serif";
        ctx.fillText(`${index + 1} · ${image.id.slice(0, 12)}`, col * SHEET_CELL + 8, row * (SHEET_CELL + label) + 20);
      }
      return { dataUrl: canvas.toDataURL("image/jpeg", 0.85), order: images.map((image) => image.id) };
    },

    exportItems: async (itemIds) => {
      const results: { item_id: string; asset_id: string }[] = [];
      for (const rawId of itemIds) {
        const found = requireItem(store.getState(), rawId);
        if (found.type === "linked" && (found.kind === "asset" || found.kind === "document")) {
          results.push({ item_id: found.id, asset_id: found.refId });
          continue;
        }
        if (found.type === "storyboard-shot") {
          const shot = useStoryboardStore
            .getState()
            .boards[found.storyboardId]?.shots.find((candidate) => candidate.id === found.shotId);
          const assetId = shot?.keyframe?.asset_id;
          if (!assetId) {
            throw new Error(`Storyboard shot "${found.id}" does not have a keyframe asset yet.`);
          }
          results.push({ item_id: found.id, asset_id: assetId });
          continue;
        }
        const image = requireImage(store.getState(), rawId);
        if (image.assetId) {
          results.push({ item_id: image.id, asset_id: image.assetId });
          continue;
        }
        const blob = await getMedia(image.mediaKey);
        if (!blob) {
          throw new Error(`The bytes of image "${image.id}" are missing from this browser.`);
        }
        const type = blob.type || "image/jpeg";
        const extension = type.split("/")[1] ?? "jpg";
        const file = new File([blob], `${(image.caption ?? "canvas-image").replace(/[^a-z0-9-_]+/gi, "-")}.${extension}`, { type });
        const asset = await useAssetStore.getState().createAsset(file, undefined, undefined, undefined, "file");
        store.getState().updateItem(image.id, { assetId: asset.id } as Partial<CanvasItem>, false);
        results.push({ item_id: image.id, asset_id: asset.id });
      }
      return results;
    },

    addImages: async ({ images, placement, title, derivedFrom }) => {
      if (images.length === 0) {
        throw new Error("Pass at least one image.");
      }
      const loaded = [];
      for (const entry of images) {
        loaded.push({ ...(await loadIntoCanvas(entry.image)), caption: entry.caption });
      }
      const state = store.getState();
      const first = loaded[0];
      const cell = fitSize(first.width, first.height, 300);
      const layout = placeGroupBeside(anchorFor(placement), loaded.length, cell, state.items, placement?.direction ?? "right");
      const useFrame = loaded.length > 1 || Boolean(title);
      const offsetX = useFrame ? 0 : FRAME_PADDING;
      const offsetY = useFrame ? 0 : FRAME_HEADER;
      const created: ImageItem[] = loaded.map((entry, index) => {
        const size = fitSize(entry.width, entry.height, Math.max(cell.width, cell.height));
        const box = layout.cells[index];
        return {
          id: newId(),
          type: "image",
          x: box.x - offsetX,
          y: box.y - offsetY,
          width: Math.min(size.width, cell.width),
          height: Math.min(size.height, cell.height),
          mediaKey: entry.mediaKey,
          assetId: entry.assetId,
          caption: entry.caption,
          status: "candidate",
          createdBy: "agent"
        };
      });
      const frame: FrameItem | null = useFrame
        ? { id: newId(), type: "frame", ...layout.frame, title: title ?? "", createdBy: "agent" }
        : null;
      const relationships: CanvasRelationship[] = (derivedFrom ?? []).flatMap((source) => {
        const resolved = requireItem(state, source.item_id);
        return created.map((image) => ({
          id: newId(),
          source: resolved.id,
          target: image.id,
          type: "derived_from" as const,
          label: source.role
        }));
      });
      state.addItems(frame ? [frame, ...created] : created, relationships);
      return { item_ids: created.map((item) => item.id), frame_id: frame?.id ?? null };
    },

    addSvg: ({ svg, title, caption, width, height, placement }) => {
      const clean = sanitizeSvg(svg);
      if (!clean) {
        throw new Error("Invalid SVG markup. Pass a valid <svg>...</svg> string.");
      }
      const state = store.getState();
      const clampedWidth = Math.max(120, Math.min(1600, Math.round(width ?? 420)));
      const clampedHeight = Math.max(90, Math.min(1200, Math.round(height ?? 300)));
      const rect = placeItemBeside(
        anchorFor(placement),
        { width: clampedWidth, height: clampedHeight },
        state.items,
        placement?.direction ?? "right"
      );
      const item: SvgItem = {
        id: newId(),
        type: "svg",
        ...rect,
        svg: clean,
        title,
        caption,
        status: "candidate",
        createdBy: "agent"
      };
      state.addItems([item]);
      return item.id;
    },

    draw: ({ targetId, shape, color, label }) => {
      const state = store.getState();
      const target = targetId ? requireItem(state, targetId) : undefined;
      const strokes = shapeToStrokes(
        shape,
        target ? { width: target.width, height: target.height } : undefined
      );
      const strokeColor: InkColor = color ?? "red";
      const inkItems: InkItem[] = strokes.map((pts) => {
        const xs = pts.map((p) => p[0]);
        const ys = pts.map((p) => p[1]);
        const minX = Math.min(...xs);
        const minY = Math.min(...ys);
        const width = Math.max(1, Math.max(...xs) - minX);
        const height = Math.max(1, Math.max(...ys) - minY);
        return {
          id: newId(),
          type: "ink",
          x: minX,
          y: minY,
          width,
          height,
          parentId: target?.id,
          points: pts.map(([px, py]) => [px - minX, py - minY]),
          color: strokeColor,
          createdBy: "agent"
        };
      });

      const itemsToAdd: CanvasItem[] = [...inkItems];
      const relationshipsToAdd: CanvasRelationship[] = [];
      let noteId: string | undefined;
      let arrowId: string | undefined;

      const trimmedLabel = label?.trim();
      if (trimmedLabel) {
        const noteWidth = 220;
        const noteHeight = estimateTextHeight(trimmedLabel, noteWidth, "note");
        const anchorRect: Rect = target
          ? absoluteRect(target, state.items)
          : (boundsOf(inkItems.map((ink) => ({ x: ink.x, y: ink.y, width: ink.width, height: ink.height }))) ??
            anchorFor(undefined));
        const noteRect = placeItemBeside(
          anchorRect,
          { width: noteWidth, height: noteHeight },
          state.items,
          "right"
        );
        const note: NoteItem = {
          id: newId(),
          type: "note",
          ...noteRect,
          content: trimmedLabel,
          createdBy: "agent"
        };
        itemsToAdd.push(note);
        noteId = note.id;
        if (target) {
          const arrow: CanvasRelationship = {
            id: newId(),
            source: note.id,
            target: target.id,
            type: "annotation"
          };
          relationshipsToAdd.push(arrow);
          arrowId = arrow.id;
        }
      }

      state.addItems(itemsToAdd, relationshipsToAdd);
      return {
        ink_ids: inkItems.map((item) => item.id),
        note_id: noteId,
        arrow_id: arrowId
      };
    },

    addCards: ({ cards, title, columns, cardWidth, placement }) => {
      if (cards.length === 0) {
        throw new Error("Pass at least one card.");
      }
      const state = store.getState();
      const width = Math.max(180, Math.min(480, Math.round(cardWidth ?? 260)));
      const cols = Math.max(
        1,
        Math.min(columns ?? (cards.length <= 4 ? cards.length : 3), cards.length)
      );
      const rows = Math.ceil(cards.length / cols);

      const prepared = cards.map((card) => {
        const kind = card.kind ?? "note";
        const content = card.title ? `${card.title}\n\n${card.content}` : card.content;
        const height = estimateTextHeight(content, width, kind);
        return { kind, content, height };
      });

      const tallest = Math.max(...prepared.map((card) => card.height));
      const useFrame = Boolean(title && title.trim().length > 0);
      const padX = useFrame ? FRAME_PADDING : 0;
      const padTop = useFrame ? FRAME_HEADER : 0;
      const padBottom = useFrame ? FRAME_PADDING : 0;
      const totalWidth = padX * 2 + cols * width + (cols - 1) * GRID_GAP;
      const totalHeight = padTop + padBottom + rows * tallest + (rows - 1) * GRID_GAP;

      const container = placeItemBeside(
        anchorFor(placement),
        { width: totalWidth, height: totalHeight },
        state.items,
        placement?.direction ?? "right"
      );

      const created: Array<NoteItem | TextItem> = prepared.map((card, index) => {
        const col = index % cols;
        const row = Math.floor(index / cols);
        const base = {
          id: newId(),
          x: container.x + padX + col * (width + GRID_GAP),
          y: container.y + padTop + row * (tallest + GRID_GAP),
          width,
          height: tallest,
          content: card.content,
          createdBy: "agent" as const
        };
        return card.kind === "text" ? { ...base, type: "text" } : { ...base, type: "note" };
      });

      const frame: FrameItem | null = useFrame
        ? {
            id: newId(),
            type: "frame",
            ...container,
            title: title!.trim(),
            createdBy: "agent"
          }
        : null;

      state.addItems(frame ? [frame, ...created] : created);
      return { item_ids: created.map((item) => item.id), frame_id: frame?.id ?? null };
    },

    addText: ({ content, kind, placement }) => {
      const state = store.getState();
      const width = kind === "note" ? 260 : 360;
      const height = estimateTextHeight(content, width, kind);
      const rect = placeItemBeside(
        anchorFor(placement),
        { width, height },
        state.items,
        placement?.direction ?? "right"
      );
      const base = { id: newId(), ...rect, content, createdBy: "agent" as const };
      const item: TextItem | NoteItem = kind === "note" ? { ...base, type: "note" } : { ...base, type: "text" };
      state.addItems([item]);
      return item.id;
    },

    annotate: ({ target, text }) => {
      const state = store.getState();
      const targetItem = requireItem(state, target);
      const layout = placeGroupBeside(anchorFor({ beside: [targetItem.id] }), 1, { width: 240, height: 110 }, state.items, "right");
      const cell = layout.cells[0];
      const note: NoteItem = {
        id: newId(),
        type: "note",
        x: cell.x - FRAME_PADDING,
        y: cell.y - FRAME_HEADER,
        width: 240,
        height: 110,
        content: text,
        createdBy: "agent"
      };
      const arrow: CanvasRelationship = { id: newId(), source: note.id, target: targetItem.id, type: "annotation" };
      state.addItems([note], [arrow]);
      return { note_id: note.id, arrow_id: arrow.id };
    },

    connect: ({ source, target, label }) => {
      const state = store.getState();
      const sourceItem = requireItem(state, source);
      const targetItem = requireItem(state, target);
      const id = newId();
      state.addRelationship({ id, source: sourceItem.id, target: targetItem.id, type: "annotation", label });
      return id;
    },

    setDecision: ({ itemIds, status, reason }) => {
      const state = store.getState();
      const targets = itemIds.map((id) => requireDecidable(state, id));
      state.checkpoint();
      store.setState((s) => ({
        revision: s.revision + 1,
        items: s.items.map((item) =>
          (item.type === "image" || item.type === "svg" || item.type === "storyboard-shot") &&
          targets.some((target) => target.id === item.id)
            ? { ...item, status, reason: status === "picked" ? (reason ?? item.reason) : reason }
            : item
        )
      }));
      return targets.map((target) => target.id);
    },

    group: ({ itemIds, title }) => {
      const state = store.getState();
      const resolvedIds = itemIds.map((id) => requireItem(state, id).id);
      const frameId = groupItems(store, resolvedIds, title ?? "", "agent");
      if (!frameId) {
        throw new Error("Nothing to group: pass items that are not frames or ink.");
      }
      return frameId;
    },

    simulate: ({ prompt, inputs, count }) => {
      const state = store.getState();
      const resolvedInputs = inputs.map((input) => ({
        ...input,
        itemId: requireItem(state, input.itemId).id
      }));
      const request = runGeneration(store, { prompt, inputs: resolvedInputs, count });
      if (!request) {
        throw new Error("The simulated request could not be placed.");
      }
      return { request_id: request.id, frame_id: request.frameId, slot_ids: request.slotIds };
    },

    focus: (itemIds) => {
      const state = store.getState();
      // The selection is the person's input to the next request, and the view is
      // theirs once they move it, so pointing changes neither.
      const resolvedIds = itemIds.map((id) => requireItem(state, id).id);
      state.setAgentTarget(resolvedIds);
      if (state.followAgent) {
        view.fitToItems(resolvedIds);
      }
    },

    removeItems: (itemIds) => {
      const state = store.getState();
      const resolvedIds = itemIds.map((id) => requireItem(state, id).id);
      state.removeItems(resolvedIds);
      return resolvedIds;
    }
  };
};

export const isReferenceRole = (role: string): role is ReferenceRole =>
  (REFERENCE_ROLES as readonly string[]).includes(role);
