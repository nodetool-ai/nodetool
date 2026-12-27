/**
 * What the agent gets with a request: the canvas as the person sees it, close
 * views of the selected pictures, and the same content in words.
 */

import type { StoreApi } from "zustand";

import type { AgentView, CreativeCanvasState } from "./CreativeCanvasStore";
import {
  captureBoard,
  captureScale,
  isPicture,
  itemRegion,
  toJpeg,
  visibleRegion,
  type CaptureOptions
} from "./canvasCapture";
import { boardFacts, tagOf } from "./canvasRemarks";
import { absoluteRect, type Rect } from "./layout";
import type { CanvasItem, ReferenceRole } from "./types";

/** Opens the added block, so a resent message is not given a second one. */
export const VIEW_HEADER = "[Canvas view]";

const VIEW_EDGE = 1568;
const CLOSE_EDGE = 1024;
const CLOSE_SCALE = 6;
const MAX_CLOSE_VIEWS = 4;

const encloses = (outer: Rect, inner: Rect): boolean =>
  inner.x >= outer.x &&
  inner.y >= outer.y &&
  inner.x + inner.width <= outer.x + outer.width &&
  inner.y + inner.height <= outer.y + outer.height;

/** Zoomed in, the picture must hold at least the detail the screen shows. */
export const viewCapture = (
  state: Pick<CreativeCanvasState, "viewport">,
  region: Rect
): CaptureOptions => ({
  region,
  maxEdge: VIEW_EDGE,
  maxScale: Math.max(2, state.viewport.zoom * 2)
});

export interface PlannedImage {
  /** Null for the whole view. */
  item: CanvasItem | null;
  options: CaptureOptions;
}

/**
 * The pictures one request carries. A selected picture gets a close view
 * unless the whole view already shows it at nearly the same size.
 */
export const planImages = (
  state: Pick<CreativeCanvasState, "items" | "selectedIds" | "viewport" | "frame">
): PlannedImage[] => {
  const region = visibleRegion(state);
  const planned: PlannedImage[] = [];
  const view = region ? viewCapture(state, region) : null;
  if (view) {
    planned.push({ item: null, options: view });
  }
  const pictures = state.items.filter(
    (item) => state.selectedIds.includes(item.id) && isPicture(item)
  );
  for (const item of pictures.slice(0, MAX_CLOSE_VIEWS)) {
    const options: CaptureOptions = {
      region: itemRegion(state, item),
      maxEdge: CLOSE_EDGE,
      maxScale: CLOSE_SCALE
    };
    const shown =
      view !== null &&
      encloses(view.region, absoluteRect(item, state.items)) &&
      captureScale(view) >= captureScale(options) * 0.8;
    if (!shown) {
      planned.push({ item, options });
    }
  }
  return planned;
};

export interface ViewOptions {
  roles?: Record<string, ReferenceRole>;
}

export const buildAgentView = async (
  state: CreativeCanvasState,
  { roles }: ViewOptions = {}
): Promise<AgentView> => {
  const planned = state.sendPicture ? planImages(state) : [];
  const images: string[] = [];
  const legend: string[] = [];
  let failed = false;
  try {
    for (const { item, options } of planned) {
      images.push(toJpeg(await captureBoard(state, options)));
      legend.push(
        item
          ? `Image ${images.length}: a close view of ${tagOf(state, item.id)} with the marks on it.`
          : `Image ${images.length}: the canvas as the user sees it. A blue outline marks the selection.`
      );
    }
  } catch (error) {
    // A browser that cannot read the pixels must still deliver the words.
    console.warn("Canvas capture failed; sending the request in words only", error);
    images.length = 0;
    legend.length = 0;
    failed = true;
  }
  const intro =
    images.length > 0
      ? [
          ...legend,
          "The yellow number at the top left of an item is its name. Use that number as the item id in the ui_canvas_* tools. The user may use it too.",
          "These images are for reading only. To edit a picture, use its asset, never one of these images."
        ]
      : [
          `${failed ? "The picture of the canvas could not be made." : "The user sent this without a picture."} Call ui_canvas_view_items to look.`,
          "Each number below is the name of an item. Use it as the item id in the ui_canvas_* tools."
        ];
  const facts = boardFacts(state, {
    selectedIds: state.selectedIds,
    region: visibleRegion(state),
    roles,
    previous: state.lastSeen
  });
  return { facts: [VIEW_HEADER, intro.join("\n"), ...facts].join("\n\n"), images };
};

/** Send a request with the board as it looks at this moment. */
export const askAgent = (
  store: StoreApi<CreativeCanvasState>,
  prompt: string,
  display?: string,
  options?: ViewOptions
): void => {
  const view = buildAgentView(store.getState(), options);
  store.getState().markSeen();
  store.getState().sendToAgent(prompt, display, view);
};
