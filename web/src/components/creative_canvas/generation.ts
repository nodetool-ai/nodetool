/**
 * Canvas image generation: reserves output slots in a frame beside the inputs
 * or beside the group they sit in, fires direct `generate_media`
 * RPC calls with distinct seeds so each slot fills independently as it
 * arrives, and supports per-slot retry and cancellation.
 *
 * Simulated mock generation (`runSimulatedGeneration`) stays available for the
 * `ui_canvas_simulate` agent layout tool.
 */

import type { StoreApi } from "zustand";

import {
  INTERRUPTED_SLOT_ERROR,
  beginSlotGeneration,
  endSlotGeneration,
  isSlotGenerationActive,
  type CreativeCanvasState
} from "./CreativeCanvasStore";
import { collectRemarks, remarkLines } from "./canvasRemarks";
import { containingFrame } from "./commands";
import { completeImageUploadRecord } from "./imageUploadState";
import {
  absoluteRect,
  boundsOf,
  fitSize,
  newId,
  placeGroupBeside
} from "./layout";
import { loadImage } from "./mediaStore";
import { mockLatency, renderMockResult, type ResolvedInput } from "./mockGeneration";
import { ensureImageAssetId } from "./placeInShot";
import type {
  CanvasItem,
  CanvasRelationship,
  FrameItem,
  GenerationInput,
  GenerationRequest,
  ImageItem,
  ReferenceRole,
  SlotItem
} from "./types";
import { batchSeeds, randomSeed } from "../create/createRequest";
import { rpcRequest } from "../../lib/websocket/rpcRequest";
import { queryClient } from "../../queryClient";
import {
  resolveImageSize,
  type ImageResolution
} from "../../stores/MediaGenerationStore";
import { useStoryboardStore } from "../../stores/storyboard/StoryboardStore";
import { redactSecretsInText } from "../../utils/bugReportBundle";
import { getErrorMessage } from "../../utils/errorHandling";
import { assetLocator } from "../../utils/mediaRef";
import { resolveMediaUri } from "../../utils/resolveMediaUri";

export interface GenerateParams {
  prompt: string;
  inputs: GenerationInput[];
  count: number;
}

export interface GenerateImageModel {
  provider: string;
  id: string;
  name?: string;
}

export interface GenerateImageParams extends GenerateParams {
  model: GenerateImageModel;
  aspectRatio: string;
  resolution: ImageResolution;
}

const CELL_EDGE = 260;
const MAX_ERROR_LENGTH = 300;
const VISUAL_ROLE_PRIORITY: readonly ReferenceRole[] = [
  "subject",
  "composition",
  "reference",
  "style",
  "lighting"
];

/** Active `generate_media` / simulated AbortControllers keyed by canvas `SlotItem.id`. */
const activeSlotControllers = new Map<string, AbortController>();

export { INTERRUPTED_SLOT_ERROR, isSlotGenerationActive };

/** Abort one in-flight slot generation and cancel it on the server. */
export const cancelSlotGeneration = (slotId: string): void => {
  const controller = activeSlotControllers.get(slotId);
  if (controller) {
    activeSlotControllers.delete(slotId);
    endSlotGeneration(slotId);
    controller.abort();
  }
};

/**
 * Abort every in-flight slot generation in `slotIds`.
 * When `store` is supplied (canvas unmount), interrupted active slots are
 * immediately marked retryable so they never persist or restore as dead spinners.
 */
export const cancelCanvasGenerations = (
  slotIds: readonly string[],
  store?: StoreApi<CreativeCanvasState>
): void => {
  for (const slotId of slotIds) {
    const wasActive = isSlotGenerationActive(slotId);
    cancelSlotGeneration(slotId);
    if (wasActive && store) {
      const slot = findSlotAcrossHistory(store.getState(), slotId);
      if (slot && !slot.error) {
        store.getState().failSlot(slotId, INTERRUPTED_SLOT_ERROR, slot.requestId);
      }
    }
  }
};

/** Whether a canvas item supplies a visual reference image for `image_edit`. */
export const isVisualGenerationInput = (item: CanvasItem | undefined): boolean => {
  if (!item) {
    return false;
  }
  if (item.type === "image" || item.type === "storyboard-shot") {
    return true;
  }
  if (item.type === "linked") {
    return (
      item.kind === "shot" ||
      (item.kind === "asset" && Boolean(item.contentType?.startsWith("image/")))
    );
  }
  return false;
};

interface ResolvedVisualReference {
  itemId: string;
  assetId: string;
  role: ReferenceRole;
  order: number;
}

const shotKeyframeAssetId = (
  storyboardId: string,
  shotId: string
): string | undefined => {
  const shot = useStoryboardStore
    .getState()
    .boards[storyboardId]?.shots.find((candidate) => candidate.id === shotId);
  if (shot?.keyframe?.asset_id) {
    return shot.keyframe.asset_id;
  }
  const uri = shot?.keyframe?.uri;
  if (uri) {
    const match = /^asset:\/\/([0-9a-f]{32}|[0-9a-f]{12})/i.exec(uri);
    if (match?.[1]) {
      return match[1];
    }
  }
  return undefined;
};

const resolveVisualInputs = async (
  store: StoreApi<CreativeCanvasState>,
  inputs: readonly GenerationInput[]
): Promise<ResolvedVisualReference[]> => {
  const state = store.getState();
  const projectId = state.projectId;
  const resolved: ResolvedVisualReference[] = [];
  const uploadedAssetByItemId = new Map<string, string>();

  for (const [order, input] of inputs.entries()) {
    const item = state.items.find((candidate) => candidate.id === input.itemId);
    if (!item) {
      continue;
    }
    let assetId: string | undefined;
    if (item.type === "image") {
      const hadAsset = Boolean(item.assetId);
      assetId = await ensureImageAssetId(item, projectId);
      if (!hadAsset) {
        uploadedAssetByItemId.set(item.id, assetId);
        completeImageUploadRecord(item.id, item.mediaKey, assetId);
      }
    } else if (item.type === "storyboard-shot") {
      assetId = shotKeyframeAssetId(item.storyboardId, item.shotId);
    } else if (item.type === "linked") {
      if (item.kind === "asset" && item.contentType?.startsWith("image/")) {
        assetId = item.refId;
      } else if (item.kind === "shot" && item.shotId) {
        assetId = shotKeyframeAssetId(item.refId, item.shotId);
      }
    }
    if (assetId) {
      resolved.push({
        itemId: item.id,
        assetId,
        role: input.role,
        order
      });
    }
  }

  if (uploadedAssetByItemId.size > 0) {
    store.setState((current) => ({
      items: current.items.map((item) => {
        if (item.type === "image") {
          const uploadedId = uploadedAssetByItemId.get(item.id);
          if (uploadedId && !item.assetId) {
            return {
              ...item,
              assetId: uploadedId,
              uploadStatus: undefined,
              uploadError: undefined
            };
          }
        }
        return item;
      })
    }));
  }

  // Primary visual reference comes first so `source_asset_id` carries the subject/base.
  return resolved.sort((a, b) => {
    const rankA = VISUAL_ROLE_PRIORITY.indexOf(a.role);
    const rankB = VISUAL_ROLE_PRIORITY.indexOf(b.role);
    if (rankA !== rankB) {
      return rankA - rankB;
    }
    return a.order - b.order;
  });
};

/**
 * Build the prompt sent to `generate_media`, combining the user's prompt with
 * any selected text/note items, attached remarks (pinned notes, ink stroke
 * words, arrow-connected notes), and multi-image role labels.
 */
export const buildCanvasGenerationPrompt = (
  basePrompt: string,
  state: Pick<CreativeCanvasState, "items" | "relationships" | "tags">,
  inputs: readonly GenerationInput[],
  visualRefs: readonly Pick<ResolvedVisualReference, "role">[]
): string => {
  const parts: string[] = [];
  const trimmed = basePrompt.trim();
  if (trimmed) {
    parts.push(trimmed);
  }

  const inputIds = inputs.map((input) => input.itemId);
  const textSnippets: string[] = [];
  for (const input of inputs) {
    const item = state.items.find((candidate) => candidate.id === input.itemId);
    if ((item?.type === "text" || item?.type === "note") && item.content.trim()) {
      const content = item.content.trim();
      if (content !== trimmed && !textSnippets.includes(content)) {
        textSnippets.push(content);
      }
    }
  }
  if (textSnippets.length > 0) {
    parts.push(textSnippets.join("\n"));
  }

  if (inputIds.length > 0) {
    const remarks = collectRemarks(state, inputIds);
    const lines = remarkLines(state, remarks);
    if (lines.length > 0) {
      parts.push(`Notes on the references:\n${lines.map((line) => `- ${line}`).join("\n")}`);
    }
  }

  if (visualRefs.length > 1) {
    const roleLine = visualRefs
      .map((ref, idx) => `image ${idx + 1} = ${ref.role}`)
      .join(", ");
    parts.push(`Reference roles: ${roleLine}.`);
  }

  return parts.join("\n\n").trim() || "Generate an image";
};

const isAbortError = (error: unknown): boolean =>
  error instanceof DOMException
    ? error.name === "AbortError"
    : error instanceof Error && error.name === "AbortError";

const sanitizeError = (error: unknown): string =>
  redactSecretsInText(getErrorMessage(error, "Image generation failed")).slice(
    0,
    MAX_ERROR_LENGTH
  );

const measureGeneratedAsset = async (
  assetId: string,
  fallback: { width: number; height: number }
): Promise<{ width: number; height: number }> => {
  try {
    const url = await resolveMediaUri(assetLocator(assetId));
    if (!url) {
      return fallback;
    }
    const img = await loadImage(url);
    if (img.width > 0 && img.height > 0) {
      return { width: img.width, height: img.height };
    }
  } catch {
    // Fall back to the requested generation dimensions when metadata fails to load.
  }
  return fallback;
};

const invalidateAssetQueries = (): void => {
  void queryClient.invalidateQueries({
    predicate: (query) => {
      const first = query.queryKey[0];
      if (first === "assets") {
        return true;
      }
      return Array.isArray(first) && first[0] === "assets";
    }
  });
};

/** Locate a pending slot in the live board or undo/redo history. */
const findSlotAcrossHistory = (
  state: CreativeCanvasState,
  slotId: string
): SlotItem | undefined => {
  const live = state.itemsById[slotId];
  if (live?.type === "slot") {
    return live;
  }
  for (const snap of state.future) {
    const found = snap.items.find(
      (item): item is SlotItem => item.id === slotId && item.type === "slot"
    );
    if (found) {
      return found;
    }
  }
  for (let i = state.past.length - 1; i >= 0; i -= 1) {
    const found = state.past[i].items.find(
      (item): item is SlotItem => item.id === slotId && item.type === "slot"
    );
    if (found) {
      return found;
    }
  }
  return undefined;
};

const fillSlotWithMedia = async (
  store: StoreApi<CreativeCanvasState>,
  request: GenerationRequest,
  slotId: string,
  seed: number,
  preparedInputs?: Promise<ResolvedVisualReference[]>
): Promise<void> => {
  const model = request.model;
  if (!model) {
    store
      .getState()
      .failSlot(slotId, "No image model was recorded for this request.", request.id);
    return;
  }

  const initialSlot = findSlotAcrossHistory(store.getState(), slotId);
  if (!initialSlot) {
    return;
  }

  const controller = new AbortController();
  activeSlotControllers.set(slotId, controller);
  beginSlotGeneration(slotId);

  try {
    const visualRefs = preparedInputs
      ? await preparedInputs
      : await resolveVisualInputs(store, request.inputs);

    if (controller.signal.aborted) {
      return;
    }

    const state = store.getState();
    const slot = findSlotAcrossHistory(state, slotId);
    if (!slot) {
      return;
    }

    const resolution = (request.resolution ?? "1K") as ImageResolution;
    const aspectRatio = request.aspectRatio ?? "16:9";
    const { width, height } = resolveImageSize(resolution, aspectRatio);
    const prompt = buildCanvasGenerationPrompt(
      request.prompt,
      state,
      request.inputs,
      visualRefs
    );

    const payload: Record<string, unknown> = {
      mode: visualRefs.length > 0 ? "image_edit" : "image",
      provider: model.provider,
      model: model.id,
      prompt,
      aspect_ratio: aspectRatio,
      resolution,
      width,
      height,
      variations: 1,
      seed
    };
    if (state.projectId) {
      payload.project_id = state.projectId;
    }
    if (visualRefs.length > 0) {
      payload.source_asset_id = visualRefs[0].assetId;
      if (visualRefs.length > 1) {
        payload.reference_images = visualRefs.slice(1).map((ref) => ({
          type: "image",
          asset_id: ref.assetId
        }));
      }
    }

    const result = await rpcRequest(
      "generate_media",
      payload,
      undefined,
      controller.signal
    );

    if (controller.signal.aborted) {
      return;
    }

    const ids: unknown = result.asset_ids;
    const assetId = Array.isArray(ids)
      ? ids.find((id): id is string => typeof id === "string" && id.length > 0)
      : undefined;
    if (!assetId) {
      throw new Error("The provider returned no image.");
    }

    // Paid asset now exists on the server regardless of local undo state.
    invalidateAssetQueries();

    const natural = await measureGeneratedAsset(assetId, { width, height });
    const size = fitSize(natural.width, natural.height, CELL_EDGE);
    const anchor = findSlotAcrossHistory(store.getState(), slotId) ?? initialSlot;

    const image: ImageItem = {
      id: slotId,
      type: "image",
      x: anchor.x,
      y: anchor.y,
      width: size.width,
      height: size.height,
      createdBy: "user",
      mediaKey: "",
      assetId,
      status: "candidate",
      requestId: request.id
    };
    if (anchor.parentId) {
      image.parentId = anchor.parentId;
    }
    store.getState().fillSlot(slotId, image, {
      prompt: request.prompt,
      kind: request.kind
    });
  } catch (error: unknown) {
    if (controller.signal.aborted || isAbortError(error)) {
      return;
    }
    store.getState().failSlot(slotId, sanitizeError(error), request.id);
  } finally {
    if (activeSlotControllers.get(slotId) === controller) {
      activeSlotControllers.delete(slotId);
      endSlotGeneration(slotId);
    }
  }
};

const reserveGenerationSlots = (
  store: StoreApi<CreativeCanvasState>,
  params: GenerateParams,
  cellSize: { width: number; height: number },
  createdBy: "user" | "agent",
  extra: Pick<GenerationRequest, "kind" | "model" | "aspectRatio" | "resolution">
): { request: GenerationRequest; slots: SlotItem[] } => {
  const state = store.getState();
  const inputItems = params.inputs
    .map((input) => state.items.find((item) => item.id === input.itemId))
    .filter((item): item is CanvasItem => Boolean(item));
  const anchor =
    boundsOf(
      // Each request is a step of its own with its own words. A step from an
      // image in a generated group starts after that group.
      inputItems.map((item) =>
        absoluteRect(containingFrame(state, item.id) ?? item, state.items)
      )
    ) ?? {
      x: -state.viewport.x / state.viewport.zoom + 80,
      y: -state.viewport.y / state.viewport.zoom + 80,
      width: 0,
      height: 0
    };

  const layout = placeGroupBeside(anchor, params.count, cellSize, state.items);
  const requestId = newId();
  const frame: FrameItem = {
    id: newId(),
    type: "frame",
    ...layout.frame,
    title: params.prompt,
    createdBy
  };
  const slots: SlotItem[] = layout.cells.map((cellRect, index) => ({
    id: newId(),
    type: "slot",
    ...cellRect,
    requestId,
    index,
    createdBy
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
    createdAt: Date.now(),
    kind: extra.kind
  };
  if (extra.model) {
    request.model = extra.model;
  }
  if (extra.aspectRatio) {
    request.aspectRatio = extra.aspectRatio;
  }
  if (extra.resolution) {
    request.resolution = extra.resolution;
  }

  state.addRequest(request, [frame, ...slots], relationships);

  return { request, slots };
};

/**
 * Generate 1..4 real images directly on the canvas via `generate_media`.
 * Reserves output slots immediately and fills each slot as its asset arrives.
 */
export const runImageGeneration = (
  store: StoreApi<CreativeCanvasState>,
  params: GenerateImageParams
): GenerationRequest => {
  const target = resolveImageSize(params.resolution, params.aspectRatio);
  const fitted = fitSize(target.width, target.height, CELL_EDGE);
  const scale = CELL_EDGE / Math.max(fitted.width, fitted.height);
  const cellSize = {
    width: Math.round(fitted.width * scale),
    height: Math.round(fitted.height * scale)
  };

  const { request, slots } = reserveGenerationSlots(store, params, cellSize, "user", {
    kind: "image",
    model: params.model,
    aspectRatio: params.aspectRatio,
    resolution: params.resolution
  });
  if (slots.length === 0) {
    return request;
  }

  const seeds = batchSeeds(slots.length);
  // Upload any local-only reference images once and share across all slots in this batch.
  const preparedInputs = resolveVisualInputs(store, request.inputs);

  slots.forEach((slot, index) => {
    void fillSlotWithMedia(store, request, slot.id, seeds[index], preparedInputs);
  });

  return request;
};

/* ----------------------------------------------------- simulated preview */

const resolveMockInputs = (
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

const fillOneSimulated = async (
  store: StoreApi<CreativeCanvasState>,
  request: GenerationRequest,
  slotId: string,
  index: number
): Promise<void> => {
  const initialSlot = findSlotAcrossHistory(store.getState(), slotId);
  if (!initialSlot) {
    return;
  }
  const controller = new AbortController();
  activeSlotControllers.set(slotId, controller);
  beginSlotGeneration(slotId);
  try {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, mockLatency());
      controller.signal.addEventListener(
        "abort",
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true }
      );
    });
    if (controller.signal.aborted) {
      return;
    }
    const state = store.getState();
    if (!findSlotAcrossHistory(state, slotId)) {
      return;
    }
    const resolved = resolveMockInputs(request.inputs, state.items);
    const result = await renderMockResult(request.prompt, resolved, index, newId());
    if (controller.signal.aborted) {
      return;
    }
    const size = fitSize(result.width, result.height, CELL_EDGE);
    const anchor = findSlotAcrossHistory(store.getState(), slotId) ?? initialSlot;
    const image: ImageItem = {
      id: slotId,
      type: "image",
      x: anchor.x,
      y: anchor.y,
      width: size.width,
      height: size.height,
      createdBy: "agent",
      mediaKey: result.mediaKey,
      caption: result.caption,
      status: "candidate",
      requestId: request.id
    };
    if (anchor.parentId) {
      image.parentId = anchor.parentId;
    }
    store.getState().fillSlot(slotId, image, {
      prompt: request.prompt,
      kind: request.kind
    });
  } catch (error) {
    if (controller.signal.aborted || isAbortError(error)) {
      return;
    }
    const message = error instanceof Error ? error.message : String(error);
    store.getState().failSlot(slotId, message, request.id);
  } finally {
    if (activeSlotControllers.get(slotId) === controller) {
      activeSlotControllers.delete(slotId);
      endSlotGeneration(slotId);
    }
  }
};

/** Simulated local canvas preview used by the `ui_canvas_simulate` agent tool. */
export const runGeneration = (
  store: StoreApi<CreativeCanvasState>,
  params: GenerateParams
): GenerationRequest => {
  const state = store.getState();
  const inputItems = params.inputs
    .map((input) => state.items.find((item) => item.id === input.itemId))
    .filter((item): item is CanvasItem => Boolean(item));
  const firstImage = inputItems.find((item) => item.type === "image");
  const cell = firstImage
    ? fitSize(firstImage.width, firstImage.height, CELL_EDGE)
    : { width: CELL_EDGE, height: CELL_EDGE };
  const scale = CELL_EDGE / Math.max(cell.width, cell.height);
  const cellSize = {
    width: Math.round(cell.width * scale),
    height: Math.round(cell.height * scale)
  };

  const { request, slots } = reserveGenerationSlots(store, params, cellSize, "agent", {
    kind: "simulate"
  });
  slots.forEach((slot, index) => {
    void fillOneSimulated(store, request, slot.id, index);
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
  state.clearSlotCompletion(slotId);
  state.updateItem(slotId, { error: undefined } as Partial<SlotItem>, false);
  if (request.kind === "image" && request.model) {
    void fillSlotWithMedia(store, request, slotId, randomSeed());
    return;
  }
  void fillOneSimulated(store, request, slotId, slot.index);
};
