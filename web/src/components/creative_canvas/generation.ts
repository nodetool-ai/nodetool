/**
 * Canvas generation commands. The UI and (later) the agent call the same
 * function: reserve output slots in a new frame beside the inputs, then fill
 * each slot independently when its result arrives.
 */

import type { StoreApi } from "zustand";

import type { CreativeCanvasState } from "./CreativeCanvasStore";
import { containingFrame } from "./commands";
import {
  CAPTION_SPACE,
  FRAME_PADDING,
  GRID_GAP,
  absoluteRect,
  boundsOf,
  fitSize,
  newId,
  placeGroupBeside,
  type GroupLayout
} from "./layout";
import { mockLatency, renderMockResult, type ResolvedInput } from "./mockGeneration";
import type {
  CanvasItem,
  CanvasRelationship,
  FrameItem,
  GenerationInput,
  GenerationRequest,
  ImageItem,
  SlotItem
} from "./types";

export interface GenerateParams {
  prompt: string;
  inputs: GenerationInput[];
  count: number;
}

const CELL_EDGE = 260;

/**
 * A request whose inputs all sit in one generated group continues that group:
 * the new row goes under the existing results and the frame grows to hold it.
 */
const followUpLayout = (
  state: CreativeCanvasState,
  inputItems: CanvasItem[],
  count: number,
  cell: { width: number; height: number }
): (GroupLayout & { frameId: string }) | null => {
  if (inputItems.length === 0) {
    return null;
  }
  const frames = inputItems.map((item) => containingFrame(state, item.id));
  const frame = frames[0];
  if (!frame || frames.some((candidate) => candidate?.id !== frame.id)) {
    return null;
  }
  if (!state.requests.some((request) => request.frameId === frame.id)) {
    return null;
  }
  const columns = Math.min(count, 4);
  const rows = Math.ceil(count / columns);
  const rowStep = cell.height + CAPTION_SPACE + GRID_GAP;
  const top = frame.y + frame.height - FRAME_PADDING + GRID_GAP;
  const cells = Array.from({ length: count }, (_, i) => ({
    x: frame.x + FRAME_PADDING + (i % columns) * (cell.width + GRID_GAP),
    y: top + Math.floor(i / columns) * rowStep,
    width: cell.width,
    height: cell.height
  }));
  const width = Math.max(
    frame.width,
    FRAME_PADDING * 2 + columns * cell.width + (columns - 1) * GRID_GAP
  );
  const height = top - frame.y + rows * rowStep - GRID_GAP + FRAME_PADDING;
  return {
    frameId: frame.id,
    frame: { x: frame.x, y: frame.y, width, height },
    cells
  };
};

const resolveInputs = (
  inputs: GenerationInput[],
  items: CanvasItem[]
): ResolvedInput[] =>
  inputs.map((input) => {
    const item = items.find((candidate) => candidate.id === input.itemId);
    if (item?.type === "image") {
      return { ...input, mediaKey: item.mediaKey };
    }
    if (item?.type === "text" || item?.type === "note") {
      return { ...input, text: item.content };
    }
    return input;
  });

const fillOne = async (
  store: StoreApi<CreativeCanvasState>,
  request: GenerationRequest,
  slotId: string,
  index: number
): Promise<void> => {
  await new Promise((resolve) => setTimeout(resolve, mockLatency()));
  const state = store.getState();
  const slot = state.items.find((item) => item.id === slotId);
  // The slot was removed while the result was in flight: drop the result.
  if (!slot || slot.type !== "slot") {
    return;
  }
  try {
    const resolved = resolveInputs(request.inputs, state.items);
    const result = await renderMockResult(request.prompt, resolved, index, newId());
    const size = fitSize(result.width, result.height, CELL_EDGE);
    const current = store.getState().items.find((item) => item.id === slotId);
    if (!current || current.type !== "slot") {
      return;
    }
    const image: ImageItem = {
      id: slotId,
      type: "image",
      x: current.x,
      y: current.y,
      width: size.width,
      height: size.height,
      createdBy: "agent",
      mediaKey: result.mediaKey,
      caption: result.caption,
      status: "candidate",
      requestId: request.id
    };
    store.getState().fillSlot(slotId, image);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    store.getState().updateItem(slotId, { error: message } as Partial<SlotItem>, false);
  }
};

export const runGeneration = (
  store: StoreApi<CreativeCanvasState>,
  params: GenerateParams
): GenerationRequest | null => {
  const state = store.getState();
  const inputItems = params.inputs
    .map((input) => state.items.find((item) => item.id === input.itemId))
    .filter((item): item is CanvasItem => Boolean(item));
  const anchor =
    boundsOf(inputItems.map((item) => absoluteRect(item, state.items))) ?? {
      x: -state.viewport.x / state.viewport.zoom + 80,
      y: -state.viewport.y / state.viewport.zoom + 80,
      width: 0,
      height: 0
    };

  const firstImage = inputItems.find((item) => item.type === "image");
  const cell = firstImage
    ? fitSize(firstImage.width, firstImage.height, CELL_EDGE)
    : { width: CELL_EDGE, height: CELL_EDGE };
  // Normalise so small references still produce comparable result sizes.
  const scale = CELL_EDGE / Math.max(cell.width, cell.height);
  const cellSize = {
    width: Math.round(cell.width * scale),
    height: Math.round(cell.height * scale)
  };

  const layout = followUpLayout(state, inputItems, params.count, cellSize) ??
    placeGroupBeside(anchor, params.count, cellSize, state.items);
  const existingFrame =
    "frameId" in layout
      ? (state.items.find((item) => item.id === layout.frameId) as FrameItem | undefined)
      : undefined;
  const requestId = newId();
  const frame: FrameItem = existingFrame
    ? { ...existingFrame, ...layout.frame }
    : {
        id: newId(),
        type: "frame",
        ...layout.frame,
        title: params.prompt,
        createdBy: "agent"
      };
  const slots: SlotItem[] = layout.cells.map((cellRect, index) => ({
    id: newId(),
    type: "slot",
    ...cellRect,
    requestId,
    index,
    createdBy: "agent"
  }));
  const relationships: CanvasRelationship[] = params.inputs.flatMap((input) =>
    slots.map((slot) => ({
      id: newId(),
      source: input.itemId,
      target: slot.id,
      type: "derived_from" as const,
      label: input.role
    }))
  );
  const request: GenerationRequest = {
    id: requestId,
    prompt: params.prompt,
    inputs: params.inputs,
    count: params.count,
    frameId: frame.id,
    slotIds: slots.map((slot) => slot.id),
    createdAt: Date.now()
  };

  if (existingFrame) {
    state.addRequest(request, slots, relationships);
    store.setState((s) => ({
      items: s.items.map((item) => (item.id === frame.id ? frame : item))
    }));
  } else {
    state.addRequest(request, [frame, ...slots], relationships);
  }
  slots.forEach((slot, index) => {
    void fillOne(store, request, slot.id, index);
  });
  return request;
};

/** Retry a single failed slot of an earlier request. */
export const retrySlot = (store: StoreApi<CreativeCanvasState>, slotId: string): void => {
  const state = store.getState();
  const slot = state.items.find((item) => item.id === slotId);
  if (!slot || slot.type !== "slot") {
    return;
  }
  const request = state.requests.find((candidate) => candidate.id === slot.requestId);
  if (!request) {
    return;
  }
  state.updateItem(slotId, { error: undefined } as Partial<SlotItem>, false);
  void fillOne(store, request, slotId, slot.index);
};
