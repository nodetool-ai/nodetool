/**
 * Creative canvas document store (prototype).
 *
 * One store per open board, delivered through `CreativeCanvasStoreContext`.
 * Undo snapshots cover layout and decisions. Results that arrive into a
 * reserved slot are written into every snapshot so undo never resurrects an
 * empty slot or discards a finished result.
 */

import { createContext, useContext } from "react";
import {
  applyCanvasCommand,
  assignCanvasTags,
  emptyDocument,
  positionCanvasItems,
  resizeCanvasItem,
  type CanvasCommand
} from "@nodetool-ai/canvas-core";
import { createStore, useStore, type StoreApi } from "zustand";

import type {
  CanvasDocument,
  CanvasItem,
  CanvasRelationship,
  CanvasTool,
  GenerationRequest,
  ImageItem,
  RecoverableCompletion,
  StoryboardShotItem
} from "./types";
import { reconcileImageUploadItems } from "./imageUploadState";
import { newId, placeItemBeside } from "./layout";

export const INTERRUPTED_SLOT_ERROR =
  "Generation interrupted. Click Retry to run again.";

/** An open view owns its jobs, even when a sibling restores the same slot IDs. */
function createSlotJobs() {
  const running = new Map<string, AbortController>();
  return {
    activeIds: (): string[] => Array.from(running.keys()),
    isActive: (id: string): boolean => running.has(id),
    start(id: string): AbortController | null {
      if (running.has(id)) {
        return null;
      }
      const controller = new AbortController();
      running.set(id, controller);
      return controller;
    },
    finish(id: string, controller: AbortController): void {
      if (running.get(id) === controller) {
        running.delete(id);
      }
    },
    cancel(id: string): void {
      const controller = running.get(id);
      running.delete(id);
      controller?.abort();
    }
  };
}

/**
 * Whether `item` is currently hidden because its parent (or an ancestor) is
 * collapsed or absent from the active board (e.g. collapsed storyboard shot).
 */
export const isCanvasItemHidden = (
  item: CanvasItem,
  itemsById: Readonly<Record<string, CanvasItem>>,
  hiddenParentIds: Readonly<Record<string, true>>
): boolean => {
  let parentId = item.parentId;
  const visited = new Set<string>([item.id]);
  while (parentId) {
    if (visited.has(parentId)) {
      return false;
    }
    visited.add(parentId);
    if (hiddenParentIds[parentId]) {
      return true;
    }
    const parent = itemsById[parentId];
    if (!parent) {
      return true;
    }
    parentId = parent.parentId;
  }
  return false;
};

interface Snapshot {
  items: CanvasItem[];
  relationships: CanvasRelationship[];
  requests: GenerationRequest[];
}

export type CanvasSaveStatus = "idle" | "saving" | "saved" | "error" | "conflict";

/** Optional generation metadata attached when recording a completed slot. */
export interface SlotCompletionMeta {
  prompt?: string;
  kind?: GenerationRequest["kind"];
  completedAt?: number;
}

/** Completed or failed slot outcome kept apart from visible items so undo never drops paid results. */
export type SlotCompletion =
  | {
      kind: "image";
      requestId?: string;
      result: CanvasItem;
      prompt?: string;
      generationKind?: GenerationRequest["kind"];
      completedAt: number;
    }
  | { kind: "error"; requestId?: string; error: string };

/** One request to the agent, tracked locally from the keypress on. */
export interface AgentTurn {
  id: string;
  /** Full text for the agent, with the item references the UI adds. */
  prompt: string;
  /** What the person typed, for the echo and for restoring a failed send. */
  display: string;
  phase: "sending" | "running";
  startedAt: number;
  /** The board as the person saw it when they sent this. */
  view?: Promise<AgentView>;
}

/** What goes to the agent beside the typed text. */
export interface AgentView {
  /** Items, remarks and changes in words, keyed by the numbers in the picture. */
  facts: string;
  /** Data URLs: the visible canvas first, then close views. */
  images: string[];
}

export interface CreativeCanvasState extends CanvasDocument {
  readonly slotJobs: ReturnType<typeof createSlotJobs>;
  selectedIds: string[];
  tool: CanvasTool;
  editingId: string | null;
  composerOpen: boolean;
  agentOpen: boolean;
  /** Persistence status for the toolbar indicator. */
  saveStatus: CanvasSaveStatus;
  /** Active AssistantChatPanel thread id, for compact bottom-bar feedback. */
  agentThreadId: string | null;
  /** The request in flight, from the keypress until the thread goes idle. */
  agentTurn: AgentTurn | null;
  /** Requests sent while a turn runs; each starts when the one before ends. */
  agentQueue: AgentTurn[];
  /** Text in the bottom composer. Lives here so a failed send can restore it. */
  agentDraft: string;
  /** Why the last request never reached the agent. */
  agentSendError: string | null;
  /** The finished turn's summary was closed. */
  agentSummaryDismissed: boolean;
  /** Items the agent is reading or has just made: where its cursor sits. */
  agentTargetIds: string[];
  /** Items to animate in, with their place in the batch for the stagger. */
  freshItems: Record<string, number>;
  /** The view follows the agent until the person moves it. */
  followAgent: boolean;
  /** Size and theme of the canvas on screen, for the picture the agent gets. */
  frame: { width: number; height: number; dark: boolean };
  /** The person can keep the picture out of a request. */
  sendPicture: boolean;
  /** The bottom composer has focus, so the item numbers show. */
  composerFocused: boolean;
  /** The board at the last request, to tell the agent what changed since. */
  lastSeen: Pick<Snapshot, "items" | "relationships"> | null;
  /** Transient `storyboard-shot` node id currently targeted by a dragged canvas picture. */
  dropTargetShotId: string | null;
  /** Transient hovered item id for the tag overlay (never persisted). */
  hoveredId: string | null;
  /** O(1) item lookup kept in sync with `items` (never persisted). */
  itemsById: Readonly<Record<string, CanvasItem>>;
  /**
   * Hidden storyboard shot node ids (collapsed scenes or shots filtered out of
   * a scene-scoped strip) whose child annotations remain in `items` with their
   * relative coordinates until visible again (never persisted).
   */
  hiddenParentIds: Readonly<Record<string, true>>;
  /**
   * Increments when item membership or non-geometry metadata changes, but not
   * on live drag/resize geometry updates. Lets metadata-only subscribers skip
   * 60fps drag frames.
   */
  structureVersion: number;
  /**
   * Completed or failed slot results keyed by slot id (never persisted).
   * Preserves paid results across undo/redo even if the request was undone
   * before the provider finished.
   */
  completedSlots: Readonly<Record<string, SlotCompletion>>;
  /**
   * Paid or completed generations that finished for a slot not present on the
   * current board (or orphaned when branching cleared `future`). Exposed in
   * the UI so the user can choose to place or dismiss each result.
   */
  recoverableCompletions: RecoverableCompletion[];
  past: Snapshot[];
  future: Snapshot[];

  /** Commit a portable edit as one history entry, including new tags. */
  runCommand: (command: CanvasCommand) => boolean;
  /** Push the current document onto the undo stack. */
  checkpoint: () => void;
  /** Restore dragged positions and pop the matching drag checkpoint without adding an undo step. */
  revertDrag: (positions: Record<string, { x: number; y: number }>) => void;
  addItems: (items: CanvasItem[], relationships?: CanvasRelationship[]) => void;
  updateItem: (id: string, patch: Partial<CanvasItem>, history?: boolean) => void;
  /** Apply live position changes during a drag; call `checkpoint` first. */
  setPositions: (positions: Record<string, { x: number; y: number }>) => void;
  setSize: (id: string, width: number, height: number) => void;
  /**
   * Atomically update an item's position and size in one store mutation and
   * one revision bump. When `checkpoint` is true, records a single undo
   * snapshot preserving `baseRect` as the pre-gesture geometry.
   */
  setItemGeometry: (
    id: string,
    rect: { x: number; y: number; width: number; height: number },
    options?: {
      checkpoint?: boolean;
      baseRect?: { x: number; y: number; width: number; height: number };
    }
  ) => boolean;
  /** Sync measured DOM height for auto-sized items without history or revision bump. */
  setMeasuredHeight: (id: string, height: number) => void;
  removeItems: (ids: string[]) => void;
  /** Atomically remove items and relationships in a single undo step. */
  removeItemsAndRelationships: (itemIds: string[], relationshipIds: string[]) => void;
  addRelationship: (relationship: CanvasRelationship) => void;
  updateRelationship: (id: string, patch: Partial<CanvasRelationship>) => void;
  removeRelationships: (ids: string[]) => void;
  addRequest: (
    request: GenerationRequest,
    items: CanvasItem[],
    relationships: CanvasRelationship[]
  ) => void;
  /** Replace a slot with its result without creating an undo step, across current view and history. */
  fillSlot: (slotId: string, result: CanvasItem, meta?: SlotCompletionMeta) => void;
  /** Record a slot failure across current view, undo/redo history, and pending completions. */
  failSlot: (slotId: string, error: string, requestId?: string) => void;
  /** Forget a recorded slot completion before retrying a failed slot. */
  clearSlotCompletion: (slotId: string) => void;
  /** Place a recoverable completed generation onto the canvas in a clean undoable step. */
  placeRecoverableCompletion: (slotId: string) => ImageItem | null;
  /** Dismiss a recoverable completed generation notice without deleting any server asset. */
  dismissRecoverableCompletion: (slotId: string) => void;
  /**
   * Reconcile the `storyboard-shot` child items owned by a strip without
   * pushing an undo snapshot. Preserves existing decision metadata, selection
   * for surviving shots, and any relationships targeting their deterministic ids.
   * `hiddenShotIds` lists shot node ids that still exist on the board but are
   * currently not shown in this strip (collapsed scenes or other scenes outside
   * a scene-scoped filter), preserving their annotations until shown again.
   */
  syncStoryboardShots: (
    stripId: string,
    shots: StoryboardShotItem[],
    stripSize?: { width: number; height: number },
    hiddenShotIds?: readonly string[]
  ) => void;
  setSelection: (ids: string[]) => void;
  setTool: (tool: CanvasTool) => void;
  setEditing: (id: string | null) => void;
  setComposerOpen: (open: boolean) => void;
  setAgentOpen: (open: boolean) => void;
  setSaveStatus: (status: CanvasSaveStatus) => void;
  setAgentThreadId: (threadId: string | null) => void;
  setAgentDraft: (draft: string) => void;
  /** Send, or queue behind the running turn. `display` is the typed text. */
  sendToAgent: (prompt: string, display?: string, view?: Promise<AgentView>) => void;
  /** The chat accepted the request. */
  agentTurnDelivered: (turnId: string) => void;
  /** The request never reached the agent: say why and give the text back. */
  failAgentTurn: (turnId: string, reason: string) => void;
  /** The thread went idle: start the next queued request, if any. */
  finishAgentTurn: () => void;
  unqueueAgentTurn: (turnId: string) => void;
  /** Return queued text to the composer, so Stop stops everything. */
  recallAgentQueue: () => void;
  dismissAgentSummary: () => void;
  setAgentTarget: (ids: string[]) => void;
  markFresh: (ids: string[]) => void;
  clearFresh: (ids: string[]) => void;
  setFollowAgent: (follow: boolean) => void;
  setFrame: (frame: CreativeCanvasState["frame"]) => void;
  setSendPicture: (send: boolean) => void;
  setComposerFocused: (focused: boolean) => void;
  setDropTargetShotId: (shotNodeId: string | null) => void;
  setHoveredId: (id: string | null) => void;
  /** Remember the board as it is now, as what the agent has seen. */
  markSeen: () => void;
  setTitle: (title: string) => void;
  setViewport: (viewport: CanvasDocument["viewport"]) => void;
  undo: () => void;
  redo: () => void;
}

const HISTORY_LIMIT = 100;

const joinDrafts = (parts: string[]): string =>
  parts.map((part) => part.trim()).filter(Boolean).join("\n");

export { emptyDocument };

export const serializeDocument = (state: CreativeCanvasState): CanvasDocument => {
  const doc: CanvasDocument = {
    id: state.id,
    title: state.title,
    revision: state.revision,
    projectId: state.projectId,
    updatedAt: new Date().toISOString(),
    items: state.items,
    relationships: state.relationships,
    requests: state.requests,
    tags: state.tags,
    nextTag: state.nextTag,
    viewport: state.viewport
  };
  if (state.recoverableCompletions.length > 0) {
    doc.recoverableCompletions = state.recoverableCompletions;
  }
  return doc;
};

/** Index items by id for O(1) lookups in node/overlay selectors. */
const indexItems = (items: readonly CanvasItem[]): Record<string, CanvasItem> => {
  const byId: Record<string, CanvasItem> = {};
  for (const item of items) {
    byId[item.id] = item;
  }
  return byId;
};

const positionSlotResult = (slot: CanvasItem, result: CanvasItem): CanvasItem => {
  if (
    slot.x === result.x &&
    slot.y === result.y &&
    slot.parentId === result.parentId
  ) {
    return result;
  }
  return {
    ...result,
    x: slot.x,
    y: slot.y,
    parentId: slot.parentId
  };
};

const applySlotCompletionToItems = (
  items: CanvasItem[],
  slotId: string,
  completion: SlotCompletion
): { items: CanvasItem[]; changed: boolean; updatedItem?: CanvasItem } => {
  let changed = false;
  let updatedItem: CanvasItem | undefined;
  const next = items.map((item) => {
    if (item.id !== slotId || item.type !== "slot") {
      return item;
    }
    if (completion.requestId && item.requestId !== completion.requestId) {
      return item;
    }
    if (completion.kind === "image") {
      changed = true;
      updatedItem = positionSlotResult(item, completion.result);
      return updatedItem;
    }
    if (item.error === completion.error) {
      return item;
    }
    changed = true;
    updatedItem = { ...item, error: completion.error };
    return updatedItem;
  });
  return { items: changed ? next : items, changed, updatedItem };
};

const buildRecoverableCompletion = (
  slotId: string,
  completion: Extract<SlotCompletion, { kind: "image" }>
): RecoverableCompletion | null => {
  if (completion.result.type !== "image") {
    return null;
  }
  const image = completion.result;
  if (!image.assetId && !image.mediaKey) {
    return null;
  }
  const entry: RecoverableCompletion = {
    slotId,
    mediaKey: image.mediaKey,
    width: image.width,
    height: image.height,
    completedAt: completion.completedAt
  };
  const requestId = completion.requestId ?? image.requestId;
  if (requestId) {
    entry.requestId = requestId;
  }
  if (image.assetId) {
    entry.assetId = image.assetId;
  }
  if (completion.generationKind) {
    entry.kind = completion.generationKind;
  }
  if (completion.prompt) {
    entry.prompt = completion.prompt;
  }
  if (image.caption) {
    entry.caption = image.caption;
  }
  return entry;
};

const upsertRecoverableCompletion = (
  list: readonly RecoverableCompletion[],
  entry: RecoverableCompletion
): RecoverableCompletion[] => {
  const filtered = list.filter((existing) => existing.slotId !== entry.slotId);
  return [...filtered, entry];
};

const findRequestMetaInState = (
  state: Pick<CreativeCanvasState, "requests" | "past" | "future">,
  requestId: string
): { prompt?: string; kind?: GenerationRequest["kind"] } | undefined => {
  const live = state.requests.find((req) => req.id === requestId);
  if (live) {
    return { prompt: live.prompt, kind: live.kind };
  }
  for (const snap of state.future) {
    const found = snap.requests.find((req) => req.id === requestId);
    if (found) {
      return { prompt: found.prompt, kind: found.kind };
    }
  }
  for (let i = state.past.length - 1; i >= 0; i -= 1) {
    const found = state.past[i].requests.find((req) => req.id === requestId);
    if (found) {
      return { prompt: found.prompt, kind: found.kind };
    }
  }
  return undefined;
};

const reconcileCompletedSlots = (
  items: CanvasItem[],
  completedSlots: Readonly<Record<string, SlotCompletion>>
): CanvasItem[] => {
  let changed = false;
  const next = items.map((item) => {
    if (item.type !== "slot") {
      return item;
    }
    const completion = completedSlots[item.id];
    if (!completion) {
      return item;
    }
    if (completion.requestId && item.requestId !== completion.requestId) {
      return item;
    }
    if (completion.kind === "image") {
      changed = true;
      return positionSlotResult(item, completion.result);
    }
    if (item.error === completion.error) {
      return item;
    }
    changed = true;
    return { ...item, error: completion.error };
  });
  return changed ? next : items;
};

/**
 * Reconcile any generating `slot` item (no `error`) that has no recorded
 * completion and no active generation controller into a retryable error state,
 * preventing eternal spinners after tab reload or undo after cancellation.
 */
const reconcileOrphanedSlots = (
  items: CanvasItem[],
  jobs: CreativeCanvasState["slotJobs"],
  completedSlots?: Readonly<Record<string, SlotCompletion>>
): CanvasItem[] => {
  let changed = false;
  const next = items.map((item) => {
    if (
      item.type !== "slot" ||
      item.error ||
      (completedSlots && completedSlots[item.id] !== undefined) ||
      jobs.isActive(item.id)
    ) {
      return item;
    }
    changed = true;
    return { ...item, error: INTERRUPTED_SLOT_ERROR };
  });
  return changed ? next : items;
};

/** Ids plus every ink item attached to them, recursively. */
const withAttached = (items: CanvasItem[], ids: string[]): Set<string> => {
  const result = new Set(ids);
  let grew = true;
  while (grew) {
    grew = false;
    for (const item of items) {
      if (item.parentId && result.has(item.parentId) && !result.has(item.id)) {
        result.add(item.id);
        grew = true;
      }
    }
  }
  return result;
};

export const createCreativeCanvasStore = (
  doc: CanvasDocument
): StoreApi<CreativeCanvasState> => {
  const slotJobs = createSlotJobs();
  const initialItems = reconcileOrphanedSlots(reconcileImageUploadItems(doc.items), slotJobs);
  const initialItemIds = new Set(initialItems.map((item) => item.id));
  const initialRecoverable = (doc.recoverableCompletions ?? []).filter(
    (entry) => !initialItemIds.has(entry.slotId)
  );
  const initialDoc: CanvasDocument =
    initialItems === doc.items ? doc : { ...doc, items: initialItems };
  const hiddenShotIdsByStrip = new Map<string, string[]>();
  const buildHiddenParentIds = (): Record<string, true> => {
    const next: Record<string, true> = {};
    for (const ids of hiddenShotIdsByStrip.values()) {
      for (const shotId of ids) {
        next[shotId] = true;
      }
    }
    return next;
  };
  const requestMetaById = new Map<
    string,
    { prompt?: string; kind?: GenerationRequest["kind"] }
  >();
  for (const req of doc.requests) {
    requestMetaById.set(req.id, { prompt: req.prompt, kind: req.kind });
  }
  const dismissedRecoverableSlotIds = new Set<string>();
  const knownRecoverableBySlotId = new Map<string, RecoverableCompletion>();
  for (const entry of initialRecoverable) {
    knownRecoverableBySlotId.set(entry.slotId, entry);
  }
  const placedRecoverableSlotByItemId = new Map<string, string>();

  const promoteOrphanedCompletions = (
    state: CreativeCanvasState,
    nextItems: readonly CanvasItem[],
    nextPast: readonly Snapshot[],
    baseRecoverable: readonly RecoverableCompletion[]
  ): RecoverableCompletion[] => {
    if (state.future.length === 0) {
      return baseRecoverable as RecoverableCompletion[];
    }
    const reachableIds = new Set<string>();
    const addReachable = (itemId: string): void => {
      reachableIds.add(itemId);
      const mappedSlotId = placedRecoverableSlotByItemId.get(itemId);
      if (mappedSlotId) {
        reachableIds.add(mappedSlotId);
      }
    };
    for (const item of nextItems) {
      addReachable(item.id);
    }
    for (const snap of nextPast) {
      for (const item of snap.items) {
        addReachable(item.id);
      }
    }
    let next = baseRecoverable as RecoverableCompletion[];
    for (const [slotId, completion] of Object.entries(state.completedSlots)) {
      if (
        completion.kind !== "image" ||
        reachableIds.has(slotId) ||
        dismissedRecoverableSlotIds.has(slotId) ||
        next.some((entry) => entry.slotId === slotId)
      ) {
        continue;
      }
      const recoverable =
        knownRecoverableBySlotId.get(slotId) ??
        buildRecoverableCompletion(slotId, completion);
      if (recoverable) {
        knownRecoverableBySlotId.set(slotId, recoverable);
        next = [...next, recoverable];
      }
    }
    for (const [slotId, recoverable] of knownRecoverableBySlotId.entries()) {
      if (
        reachableIds.has(slotId) ||
        dismissedRecoverableSlotIds.has(slotId) ||
        next.some((entry) => entry.slotId === slotId)
      ) {
        continue;
      }
      next = [...next, recoverable];
    }
    return next;
  };

  // True only during live geometry writes (`setPositions`, `setSize`,
  // `setMeasuredHeight`), which never add/remove items or change tags.
  let inGeometryUpdate = false;
  const runGeometryUpdate = (fn: () => void): void => {
    inGeometryUpdate = true;
    try {
      fn();
    } finally {
      inGeometryUpdate = false;
    }
  };
  const store = createStore<CreativeCanvasState>()((set, get) => {
    const snapshot = (): Snapshot => {
      const { items, relationships, requests } = get();
      return { items, relationships, requests };
    };
    const commit = (patch: Partial<CreativeCanvasState>): void => {
      set((state) => {
        const nextPast = [...state.past, snapshot()].slice(-HISTORY_LIMIT);
        const nextItems = patch.items ?? state.items;
        const baseRecoverable =
          patch.recoverableCompletions ?? state.recoverableCompletions;
        const nextRecoverable = promoteOrphanedCompletions(
          state,
          nextItems,
          nextPast,
          baseRecoverable
        );
        const next: Partial<CreativeCanvasState> = {
          past: nextPast,
          future: [],
          revision: state.revision + 1,
          ...patch
        };
        if (nextRecoverable !== state.recoverableCompletions) {
          next.recoverableCompletions = nextRecoverable;
        }
        if (patch.items) {
          next.itemsById = indexItems(patch.items);
          next.structureVersion = state.structureVersion + 1;
        }
        return next;
      });
    };

    return {
      ...initialDoc,
      ...assignCanvasTags(initialDoc),
      slotJobs,
      selectedIds: [],
      tool: "select",
      editingId: null,
      composerOpen: false,
      agentOpen: false,
      saveStatus: "idle",
      agentThreadId: null,
      agentTurn: null,
      agentQueue: [],
      agentDraft: "",
      agentSendError: null,
      agentSummaryDismissed: false,
      agentTargetIds: [],
      freshItems: {},
      followAgent: true,
      frame: { width: 0, height: 0, dark: true },
      sendPicture: true,
      composerFocused: false,
      lastSeen: null,
      dropTargetShotId: null,
      hoveredId: null,
      itemsById: indexItems(initialItems),
      hiddenParentIds: {},
      structureVersion: 0,
      completedSlots: {},
      recoverableCompletions: initialRecoverable,
      past: [],
      future: [],

      runCommand: (command) => {
        const current = get();
        const next = applyCanvasCommand(current, command);
        if (next === current) {
          return false;
        }
        commit({
          ...(next.items !== current.items && { items: next.items }),
          ...(next.relationships !== current.relationships && { relationships: next.relationships }),
          tags: next.tags,
          nextTag: next.nextTag
        });
        return true;
      },

      checkpoint: () =>
        set((state) => {
          const nextPast = [...state.past, snapshot()].slice(-HISTORY_LIMIT);
          const nextRecoverable = promoteOrphanedCompletions(
            state,
            state.items,
            nextPast,
            state.recoverableCompletions
          );
          if (nextRecoverable !== state.recoverableCompletions) {
            return {
              past: nextPast,
              future: [],
              recoverableCompletions: nextRecoverable,
              revision: state.revision + 1
            };
          }
          return {
            past: nextPast,
            future: []
          };
        }),

      revertDrag: (positions) =>
        set((state) => {
          const items = state.items.map((item) =>
            positions[item.id] ? { ...item, ...positions[item.id] } : item
          );
          return {
            items,
            itemsById: indexItems(items),
            past: state.past.length > 0 ? state.past.slice(0, -1) : state.past
          };
        }),

      addItems: (items, relationships = []) =>
        commit({
          items: [...get().items, ...items],
          relationships: [...get().relationships, ...relationships]
        }),

      updateItem: (id, patch, history = true) => {
        const current = get().itemsById[id];
        if (!current) {
          return;
        }
        const updated = { ...current, ...patch } as CanvasItem;
        const items = get().items.map((item) => (item.id === id ? updated : item));
        if (history) {
          commit({ items });
        } else {
          set((state) => ({
            items,
            itemsById: { ...state.itemsById, [id]: updated },
            structureVersion: state.structureVersion + 1,
            revision: state.revision + 1
          }));
        }
      },

      setPositions: (positions) =>
        runGeometryUpdate(() => {
          set((state) => {
            const moved = positionCanvasItems(state.items, positions);
            if (!moved) {
              return state;
            }
            const itemsById = { ...state.itemsById };
            for (const item of moved.changed) {
              itemsById[item.id] = item;
            }
            return { revision: state.revision + 1, items: moved.items, itemsById };
          });
        }),

      setSize: (id, width, height) =>
        runGeometryUpdate(() => {
          set((state) => {
            const current = state.itemsById[id];
            const resized = current && resizeCanvasItem(current, width, height);
            if (!resized || resized === current) {
              return state;
            }
            return {
              revision: state.revision + 1,
              items: state.items.map((item) => (item.id === id ? resized : item)),
              itemsById: { ...state.itemsById, [id]: resized }
            };
          });
        }),

      setItemGeometry: (id, rect, options) => {
        if (
          !Number.isFinite(rect.x) ||
          !Number.isFinite(rect.y) ||
          !Number.isFinite(rect.width) ||
          !Number.isFinite(rect.height) ||
          rect.width <= 0 ||
          rect.height <= 0
        ) {
          return false;
        }
        const GEOMETRY_EPSILON = 1e-6;
        const sameRect = (
          a: { x: number; y: number; width: number; height: number },
          b: { x: number; y: number; width: number; height: number }
        ): boolean =>
          Math.abs(a.x - b.x) <= GEOMETRY_EPSILON &&
          Math.abs(a.y - b.y) <= GEOMETRY_EPSILON &&
          Math.abs(a.width - b.width) <= GEOMETRY_EPSILON &&
          Math.abs(a.height - b.height) <= GEOMETRY_EPSILON;

        const baseRect =
          options?.baseRect &&
          Number.isFinite(options.baseRect.x) &&
          Number.isFinite(options.baseRect.y) &&
          Number.isFinite(options.baseRect.width) &&
          Number.isFinite(options.baseRect.height) &&
          options.baseRect.width > 0 &&
          options.baseRect.height > 0
            ? options.baseRect
            : undefined;

        let applied = false;
        runGeometryUpdate(() => {
          set((state) => {
            const current = state.itemsById[id];
            if (!current) {
              return state;
            }

            const isAutoHeight =
              current.type === "text" ||
              current.type === "note" ||
              current.type === "take";

            let targetRect = rect;
            let reconcileAutoHeightSnapshot = false;

            if (baseRect) {
              const xywMatch =
                Math.abs(current.x - baseRect.x) <= GEOMETRY_EPSILON &&
                Math.abs(current.y - baseRect.y) <= GEOMETRY_EPSILON &&
                Math.abs(current.width - baseRect.width) <= GEOMETRY_EPSILON;
              const heightMatches =
                Math.abs(current.height - baseRect.height) <= GEOMETRY_EPSILON;

              if (xywMatch && !heightMatches && isAutoHeight) {
                // Only provisional autoHeight measurement drifted since gesture
                // start: keep exact rect and restore pre-gesture height in the
                // undo snapshot.
                reconcileAutoHeightSnapshot = true;
              } else if (!xywMatch || (!heightMatches && !isAutoHeight)) {
                // An intervening committed edit changed x/y/width (or fixed
                // height) while the resize gesture was in flight. Rebase the
                // gesture delta onto `current` and preserve `state.items`
                // verbatim in undo history so the intervening edit is never
                // overwritten or lost.
                const rebasedX = current.x + (rect.x - baseRect.x);
                const rebasedY = current.y + (rect.y - baseRect.y);
                const rebasedWidth = current.width + (rect.width - baseRect.width);
                const rebasedHeight = isAutoHeight
                  ? rect.height
                  : current.height + (rect.height - baseRect.height);
                if (
                  !Number.isFinite(rebasedX) ||
                  !Number.isFinite(rebasedY) ||
                  !Number.isFinite(rebasedWidth) ||
                  !Number.isFinite(rebasedHeight) ||
                  rebasedWidth <= 0 ||
                  rebasedHeight <= 0
                ) {
                  return state;
                }
                targetRect = {
                  x: rebasedX,
                  y: rebasedY,
                  width: rebasedWidth,
                  height: rebasedHeight
                };
              }
            }

            if (
              sameRect(current, targetRect) &&
              (!reconcileAutoHeightSnapshot || !baseRect || sameRect(baseRect, targetRect))
            ) {
              return state;
            }

            const updated: CanvasItem = {
              ...current,
              x: targetRect.x,
              y: targetRect.y,
              width: targetRect.width,
              height: targetRect.height
            };
            const nextItems = state.items.map((item) =>
              item.id === id ? updated : item
            );
            const nextItemsById = { ...state.itemsById, [id]: updated };
            applied = true;

            if (!options?.checkpoint) {
              return {
                revision: state.revision + 1,
                items: nextItems,
                itemsById: nextItemsById
              };
            }

            const snapshotItems =
              reconcileAutoHeightSnapshot && baseRect
                ? state.items.map((item) =>
                    item.id === id
                      ? { ...item, height: baseRect.height }
                      : item
                  )
                : state.items;
            const nextPast = [
              ...state.past,
              {
                items: snapshotItems,
                relationships: state.relationships,
                requests: state.requests
              }
            ].slice(-HISTORY_LIMIT);
            const nextRecoverable = promoteOrphanedCompletions(
              state,
              nextItems,
              nextPast,
              state.recoverableCompletions
            );
            return {
              past: nextPast,
              future: [],
              revision: state.revision + 1,
              items: nextItems,
              itemsById: nextItemsById,
              ...(nextRecoverable !== state.recoverableCompletions
                ? { recoverableCompletions: nextRecoverable }
                : undefined)
            };
          });
        });
        return applied;
      },

      setMeasuredHeight: (id, height) => {
        const measured = Math.ceil(height);
        const current = get().itemsById[id];
        if (!current || Math.abs(current.height - measured) <= 2) {
          return;
        }
        const resized = { ...current, height: measured };
        runGeometryUpdate(() => {
          set((state) => ({
            items: state.items.map((item) => (item.id === id ? resized : item)),
            itemsById: { ...state.itemsById, [id]: resized }
          }));
        });
      },

      removeItems: (ids) => {
        get().removeItemsAndRelationships(ids, []);
      },

      removeItemsAndRelationships: (itemIds, relationshipIds) => {
        const state = get();
        // Storyboard shots are owned by their strip and cannot be deleted
        // directly; deleting the strip itself removes all its shots via
        // `withAttached` and cleans up any collapsed-shot children.
        const rootItemIds = itemIds.filter((id) => {
          const item = state.itemsById[id];
          return item !== undefined && item.type !== "storyboard-shot";
        });
        const seeds = [...rootItemIds];
        const removedStripIds: string[] = [];
        for (const id of rootItemIds) {
          const item = state.itemsById[id];
          if (item?.type === "storyboard-strip") {
            removedStripIds.push(id);
            const hidden = hiddenShotIdsByStrip.get(id);
            if (hidden) {
              seeds.push(...hidden);
            }
            const prefix = `sbshot:${id}:`;
            for (const candidate of state.items) {
              if (candidate.parentId?.startsWith(prefix)) {
                seeds.push(candidate.id);
              }
            }
          }
        }
        const doomed = withAttached(state.items, seeds);
        const existingRelIds = new Set(state.relationships.map((rel) => rel.id));
        const doomedRelIds = new Set(
          relationshipIds.filter((id) => existingRelIds.has(id))
        );
        if (doomed.size === 0 && doomedRelIds.size === 0) {
          return;
        }
        let hiddenParentIdsPatch: Record<string, true> | undefined;
        if (removedStripIds.length > 0) {
          for (const stripId of removedStripIds) {
            hiddenShotIdsByStrip.delete(stripId);
          }
          hiddenParentIdsPatch = buildHiddenParentIds();
        }
        commit({
          items: state.items.filter((item) => !doomed.has(item.id)),
          relationships: state.relationships.filter(
            (rel) =>
              !doomedRelIds.has(rel.id) &&
              !doomed.has(rel.source) &&
              !doomed.has(rel.target)
          ),
          selectedIds: state.selectedIds.filter((id) => !doomed.has(id)),
          ...(state.editingId && doomed.has(state.editingId)
            ? { editingId: null }
            : undefined),
          ...(hiddenParentIdsPatch ? { hiddenParentIds: hiddenParentIdsPatch } : undefined)
        });
      },

      addRelationship: (relationship) =>
        commit({ relationships: [...get().relationships, relationship] }),

      updateRelationship: (id, patch) =>
        commit({
          relationships: get().relationships.map((rel) =>
            rel.id === id ? { ...rel, ...patch } : rel
          )
        }),

      removeRelationships: (ids) => {
        get().removeItemsAndRelationships([], ids);
      },

      addRequest: (request, items, relationships) => {
        requestMetaById.set(request.id, {
          prompt: request.prompt,
          kind: request.kind
        });
        commit({
          requests: [...get().requests, request],
          items: [...get().items, ...items],
          relationships: [...get().relationships, ...relationships]
        });
      },

      fillSlot: (slotId, result, meta) => {
        const requestId = result.type === "image" ? result.requestId : undefined;
        set((state) => {
          const fallbackMeta = requestId
            ? (requestMetaById.get(requestId) ??
              findRequestMetaInState(state, requestId))
            : undefined;
          const completion: Extract<SlotCompletion, { kind: "image" }> = {
            kind: "image",
            requestId,
            result,
            prompt: meta?.prompt ?? fallbackMeta?.prompt,
            generationKind: meta?.kind ?? fallbackMeta?.kind,
            completedAt: meta?.completedAt ?? Date.now()
          };
          const currentApplied = applySlotCompletionToItems(
            state.items,
            slotId,
            completion
          );
          const nextPast = state.past.map((snap) => {
            const applied = applySlotCompletionToItems(snap.items, slotId, completion);
            return applied.changed ? { ...snap, items: applied.items } : snap;
          });
          const nextFuture = state.future.map((snap) => {
            const applied = applySlotCompletionToItems(snap.items, slotId, completion);
            return applied.changed ? { ...snap, items: applied.items } : snap;
          });
          const patch: Partial<CreativeCanvasState> = {
            completedSlots: { ...state.completedSlots, [slotId]: completion },
            past: nextPast,
            future: nextFuture
          };
          if (currentApplied.changed && currentApplied.updatedItem) {
            patch.items = currentApplied.items;
            patch.itemsById = {
              ...state.itemsById,
              [slotId]: currentApplied.updatedItem
            };
            patch.structureVersion = state.structureVersion + 1;
            patch.revision = state.revision + 1;
            if (state.recoverableCompletions.some((entry) => entry.slotId === slotId)) {
              patch.recoverableCompletions = state.recoverableCompletions.filter(
                (entry) => entry.slotId !== slotId
              );
            }
          } else if (
            !state.itemsById[slotId] &&
            !dismissedRecoverableSlotIds.has(slotId)
          ) {
            const recoverable = buildRecoverableCompletion(slotId, completion);
            if (recoverable) {
              knownRecoverableBySlotId.set(slotId, recoverable);
              patch.recoverableCompletions = upsertRecoverableCompletion(
                state.recoverableCompletions,
                recoverable
              );
              patch.revision = state.revision + 1;
            }
          }
          return patch;
        });
      },

      failSlot: (slotId, error, requestId) => {
        const completion: SlotCompletion = { kind: "error", requestId, error };
        set((state) => {
          const currentApplied = applySlotCompletionToItems(
            state.items,
            slotId,
            completion
          );
          const nextPast = state.past.map((snap) => {
            const applied = applySlotCompletionToItems(snap.items, slotId, completion);
            return applied.changed ? { ...snap, items: applied.items } : snap;
          });
          const nextFuture = state.future.map((snap) => {
            const applied = applySlotCompletionToItems(snap.items, slotId, completion);
            return applied.changed ? { ...snap, items: applied.items } : snap;
          });
          const patch: Partial<CreativeCanvasState> = {
            completedSlots: { ...state.completedSlots, [slotId]: completion },
            past: nextPast,
            future: nextFuture
          };
          if (currentApplied.changed && currentApplied.updatedItem) {
            patch.items = currentApplied.items;
            patch.itemsById = {
              ...state.itemsById,
              [slotId]: currentApplied.updatedItem
            };
            patch.structureVersion = state.structureVersion + 1;
            patch.revision = state.revision + 1;
          }
          return patch;
        });
      },

      clearSlotCompletion: (slotId) => {
        dismissedRecoverableSlotIds.delete(slotId);
        knownRecoverableBySlotId.delete(slotId);
        set((state) => {
          const hasCompleted = slotId in state.completedSlots;
          const hasRecoverable = state.recoverableCompletions.some(
            (entry) => entry.slotId === slotId
          );
          if (!hasCompleted && !hasRecoverable) {
            return state;
          }
          const patch: Partial<CreativeCanvasState> = {};
          if (hasCompleted) {
            const nextCompleted = { ...state.completedSlots };
            delete nextCompleted[slotId];
            patch.completedSlots = nextCompleted;
          }
          if (hasRecoverable) {
            patch.recoverableCompletions = state.recoverableCompletions.filter(
              (entry) => entry.slotId !== slotId
            );
          }
          return patch;
        });
      },

      placeRecoverableCompletion: (slotId) => {
        const state = get();
        const entry = state.recoverableCompletions.find(
          (candidate) => candidate.slotId === slotId
        );
        if (!entry) {
          return null;
        }
        const width = entry.width > 0 ? entry.width : 260;
        const height = entry.height > 0 ? entry.height : 180;
        const zoom = state.viewport.zoom > 0 ? state.viewport.zoom : 1;
        const anchorX =
          state.frame.width > 0
            ? (-state.viewport.x + state.frame.width / 2) / zoom - width / 2
            : -state.viewport.x / zoom + 80;
        const anchorY =
          state.frame.height > 0
            ? (-state.viewport.y + state.frame.height / 2) / zoom - height / 2
            : -state.viewport.y / zoom + 80;
        const rect = placeItemBeside(
          { x: anchorX, y: anchorY, width: 0, height: 0 },
          { width, height },
          state.items,
          "right"
        );
        const placedId = state.itemsById[entry.slotId] ? newId() : entry.slotId;
        const placed: ImageItem = {
          id: placedId,
          type: "image",
          x: rect.x,
          y: rect.y,
          width: rect.width,
          height: rect.height,
          mediaKey: entry.mediaKey,
          createdBy: "user",
          status: "candidate"
        };
        if (entry.assetId) {
          placed.assetId = entry.assetId;
        }
        if (entry.requestId) {
          placed.requestId = entry.requestId;
        }
        if (entry.caption) {
          placed.caption = entry.caption;
        } else if (entry.prompt) {
          placed.caption = entry.prompt;
        }
        knownRecoverableBySlotId.set(slotId, entry);
        placedRecoverableSlotByItemId.set(placed.id, slotId);
        commit({
          items: [...state.items, placed],
          selectedIds: [placed.id],
          recoverableCompletions: state.recoverableCompletions.filter(
            (candidate) => candidate.slotId !== slotId
          )
        });
        return placed;
      },

      dismissRecoverableCompletion: (slotId) => {
        dismissedRecoverableSlotIds.add(slotId);
        knownRecoverableBySlotId.delete(slotId);
        set((state) => {
          if (!state.recoverableCompletions.some((entry) => entry.slotId === slotId)) {
            return state;
          }
          return {
            recoverableCompletions: state.recoverableCompletions.filter(
              (entry) => entry.slotId !== slotId
            ),
            revision: state.revision + 1
          };
        });
      },

      syncStoryboardShots: (stripId, shots, stripSize, hiddenShotIds = []) => {
        const state = get();
        const existingShots: StoryboardShotItem[] = [];
        const existingById = new Map<string, StoryboardShotItem>();
        let stripItem: CanvasItem | undefined;
        for (const item of state.items) {
          if (item.id === stripId) {
            stripItem = item;
          } else if (item.type === "storyboard-shot" && item.stripId === stripId) {
            existingShots.push(item);
            existingById.set(item.id, item);
          }
        }
        if (!stripItem) {
          return;
        }

        const reconciled: StoryboardShotItem[] = shots.map((incoming) => {
          const prev = existingById.get(incoming.id);
          return {
            ...incoming,
            status: prev?.status ?? incoming.status,
            reason: prev?.reason ?? incoming.reason
          };
        });

        const nextShotIds = new Set(reconciled.map((s) => s.id));
        const hiddenShotIdSet = new Set(hiddenShotIds);
        const prevHidden = hiddenShotIdsByStrip.get(stripId) ?? [];
        const hiddenChanged =
          prevHidden.length !== hiddenShotIds.length ||
          hiddenShotIds.some((id, idx) => prevHidden[idx] !== id);

        // Identify shots that were truly deleted from the storyboard (neither
        // visible in this strip nor present elsewhere on the board) so their
        // orphaned children and arrows can be cleaned up without disturbing
        // annotations on collapsed or filtered-out shots.
        const stripShotPrefix = `sbshot:${stripId}:`;
        const trulyDeletedShotIds = new Set<string>();
        for (const prevShot of existingShots) {
          if (!nextShotIds.has(prevShot.id) && !hiddenShotIdSet.has(prevShot.id)) {
            trulyDeletedShotIds.add(prevShot.id);
          }
        }
        for (const prevHiddenId of prevHidden) {
          if (!nextShotIds.has(prevHiddenId) && !hiddenShotIdSet.has(prevHiddenId)) {
            trulyDeletedShotIds.add(prevHiddenId);
          }
        }
        for (const item of state.items) {
          if (
            item.parentId &&
            item.parentId.startsWith(stripShotPrefix) &&
            !nextShotIds.has(item.parentId) &&
            !hiddenShotIdSet.has(item.parentId)
          ) {
            trulyDeletedShotIds.add(item.parentId);
          }
        }
        for (const rel of state.relationships) {
          if (
            rel.source.startsWith(stripShotPrefix) &&
            !nextShotIds.has(rel.source) &&
            !hiddenShotIdSet.has(rel.source)
          ) {
            trulyDeletedShotIds.add(rel.source);
          }
          if (
            rel.target.startsWith(stripShotPrefix) &&
            !nextShotIds.has(rel.target) &&
            !hiddenShotIdSet.has(rel.target)
          ) {
            trulyDeletedShotIds.add(rel.target);
          }
        }
        const orphanedFromDeletedShots =
          trulyDeletedShotIds.size > 0
            ? withAttached(state.items, [...trulyDeletedShotIds])
            : new Set<string>();
        const hasOrphanedChildren = state.items.some(
          (item) =>
            item.type !== "storyboard-shot" && orphanedFromDeletedShots.has(item.id)
        );
        const hasOrphanedRels =
          orphanedFromDeletedShots.size > 0 &&
          state.relationships.some(
            (rel) =>
              orphanedFromDeletedShots.has(rel.source) ||
              orphanedFromDeletedShots.has(rel.target)
          );

        const sizeChanged =
          stripSize !== undefined &&
          (Math.abs(stripItem.width - stripSize.width) > 0.5 ||
            Math.abs(stripItem.height - stripSize.height) > 0.5);

        const shotsChanged =
          existingShots.length !== reconciled.length ||
          reconciled.some((next, idx) => {
            const prev = existingShots[idx];
            return (
              !prev ||
              prev.id !== next.id ||
              prev.storyboardId !== next.storyboardId ||
              prev.shotId !== next.shotId ||
              prev.sceneId !== next.sceneId ||
              prev.parentId !== next.parentId ||
              Math.abs(prev.x - next.x) > 0.5 ||
              Math.abs(prev.y - next.y) > 0.5 ||
              Math.abs(prev.width - next.width) > 0.5 ||
              Math.abs(prev.height - next.height) > 0.5
            );
          });

        if (
          !sizeChanged &&
          !shotsChanged &&
          !hiddenChanged &&
          !hasOrphanedChildren &&
          !hasOrphanedRels
        ) {
          return;
        }

        if (hiddenShotIds.length > 0) {
          hiddenShotIdsByStrip.set(stripId, [...hiddenShotIds]);
        } else {
          hiddenShotIdsByStrip.delete(stripId);
        }
        const nextHiddenParentIds = buildHiddenParentIds();

        const nextItems: CanvasItem[] = [];
        for (const item of state.items) {
          if (item.type === "storyboard-shot" && item.stripId === stripId) {
            continue;
          }
          if (orphanedFromDeletedShots.has(item.id)) {
            continue;
          }
          if (item.id === stripId && stripSize) {
            nextItems.push({ ...item, width: stripSize.width, height: stripSize.height });
          } else {
            nextItems.push(item);
          }
        }
        nextItems.push(...reconciled);
        const nextById = indexItems(nextItems);

        const nextRelationships = hasOrphanedRels
          ? state.relationships.filter(
              (rel) =>
                !orphanedFromDeletedShots.has(rel.source) &&
                !orphanedFromDeletedShots.has(rel.target)
            )
          : state.relationships;

        const nextSelectedIds = state.selectedIds.filter((id) => {
          const item = nextById[id];
          if (!item) {
            return false;
          }
          return !isCanvasItemHidden(item, nextById, nextHiddenParentIds);
        });
        const nextEditingId =
          state.editingId &&
          (!nextById[state.editingId] ||
            isCanvasItemHidden(nextById[state.editingId], nextById, nextHiddenParentIds))
            ? null
            : state.editingId;

        set((current) => ({
          items: nextItems,
          itemsById: nextById,
          hiddenParentIds: nextHiddenParentIds,
          relationships: nextRelationships,
          structureVersion: current.structureVersion + 1,
          selectedIds: nextSelectedIds,
          editingId: nextEditingId
        }));
      },

      setSelection: (ids) => {
        const current = get().selectedIds;
        if (
          current.length === ids.length &&
          current.every((id, index) => id === ids[index])
        ) {
          return;
        }
        set({ selectedIds: ids, composerOpen: false });
      },
      setTool: (tool) => set({ tool }),
      setEditing: (editingId) => set({ editingId }),
      setComposerOpen: (composerOpen) => set({ composerOpen }),
      setAgentOpen: (agentOpen) => set({ agentOpen }),
      setSaveStatus: (saveStatus) => set({ saveStatus }),
      // Another conversation has not seen this board.
      setAgentThreadId: (agentThreadId) =>
        set((state) =>
          // The first message creates the thread, which is not a change of thread.
          state.agentThreadId === null || state.agentThreadId === agentThreadId
            ? { agentThreadId }
            : { agentThreadId, lastSeen: null }
        ),
      setAgentDraft: (agentDraft) => set({ agentDraft }),
      sendToAgent: (prompt, display = prompt, view) => {
        const turn: AgentTurn = {
          id: newId(),
          prompt,
          display,
          phase: "sending",
          startedAt: Date.now(),
          view
        };
        if (get().agentTurn) {
          set((state) => ({ composerOpen: false, agentQueue: [...state.agentQueue, turn] }));
          return;
        }
        set((state) => ({
          composerOpen: false,
          agentTurn: turn,
          agentSendError: null,
          agentSummaryDismissed: false,
          // The agent starts at the selection, before any network round trip.
          agentTargetIds: [...state.selectedIds],
          followAgent: true
        }));
      },
      agentTurnDelivered: (turnId) =>
        set((state) =>
          state.agentTurn?.id === turnId
            ? { agentTurn: { ...state.agentTurn, phase: "running" } }
            : {}
        ),
      failAgentTurn: (turnId, reason) =>
        set((state) => {
          if (state.agentTurn?.id !== turnId) {
            return {};
          }
          return {
            agentTurn: null,
            agentQueue: [],
            agentSendError: reason,
            agentTargetIds: [],
            lastSeen: null,
            agentDraft: joinDrafts([
              state.agentTurn.display,
              ...state.agentQueue.map((turn) => turn.display),
              state.agentDraft
            ])
          };
        }),
      finishAgentTurn: () =>
        set((state) => {
          const [next, ...rest] = state.agentQueue;
          return {
            agentTurn: next ? { ...next, startedAt: Date.now() } : null,
            agentQueue: rest,
            agentTargetIds: next ? state.agentTargetIds : []
          };
        }),
      unqueueAgentTurn: (turnId) =>
        set((state) => ({ agentQueue: state.agentQueue.filter((turn) => turn.id !== turnId) })),
      recallAgentQueue: () =>
        set((state) => ({
          agentQueue: [],
          agentDraft: joinDrafts([
            ...state.agentQueue.map((turn) => turn.display),
            state.agentDraft
          ])
        })),
      dismissAgentSummary: () => set({ agentSummaryDismissed: true, agentSendError: null }),
      setAgentTarget: (agentTargetIds) => set({ agentTargetIds }),
      markFresh: (ids) =>
        set((state) => ({
          freshItems: {
            ...state.freshItems,
            ...Object.fromEntries(ids.map((id, index) => [id, index]))
          }
        })),
      clearFresh: (ids) =>
        set((state) => ({
          freshItems: Object.fromEntries(
            Object.entries(state.freshItems).filter(([id]) => !ids.includes(id))
          )
        })),
      setFollowAgent: (followAgent) => {
        if (get().followAgent !== followAgent) {
          set({ followAgent });
        }
      },
      setFrame: (frame) => set({ frame }),
      setSendPicture: (sendPicture) => set({ sendPicture }),
      setComposerFocused: (composerFocused) => set({ composerFocused }),
      setDropTargetShotId: (dropTargetShotId) => {
        if (get().dropTargetShotId !== dropTargetShotId) {
          set({ dropTargetShotId });
        }
      },
      setHoveredId: (hoveredId) => {
        if (get().hoveredId !== hoveredId) {
          set({ hoveredId });
        }
      },
      markSeen: () =>
        set(({ items, relationships }) => ({ lastSeen: { items, relationships } })),
      setTitle: (title) => set((state) => ({ title, revision: state.revision + 1 })),
      setViewport: (viewport) => set({ viewport }),

      undo: () => {
        const { past } = get();
        const previous = past[past.length - 1];
        if (!previous) {
          return;
        }
        set((state) => {
          const items = reconcileImageUploadItems(
            reconcileOrphanedSlots(
              reconcileCompletedSlots(previous.items, state.completedSlots),
              slotJobs,
              state.completedSlots
            )
          );
          const restoredIds = new Set<string>();
          for (const item of items) {
            restoredIds.add(item.id);
            const mapped = placedRecoverableSlotByItemId.get(item.id);
            if (mapped) {
              restoredIds.add(mapped);
            }
          }
          let recoverableCompletions = state.recoverableCompletions.filter(
            (entry) => !restoredIds.has(entry.slotId)
          );
          // Reversing a recovery placement restores the recovery affordance
          // unless the user explicitly dismissed it.
          for (const item of state.items) {
            const mappedSlotId = placedRecoverableSlotByItemId.get(item.id);
            if (
              !mappedSlotId ||
              restoredIds.has(mappedSlotId) ||
              dismissedRecoverableSlotIds.has(mappedSlotId)
            ) {
              continue;
            }
            const known = knownRecoverableBySlotId.get(mappedSlotId);
            if (known) {
              recoverableCompletions = upsertRecoverableCompletion(
                recoverableCompletions,
                known
              );
            }
          }
          return {
            ...previous,
            items,
            itemsById: indexItems(items),
            recoverableCompletions,
            structureVersion: state.structureVersion + 1,
            past: past.slice(0, -1),
            future: [snapshot(), ...state.future],
            revision: state.revision + 1,
            editingId: null
          };
        });
      },
      redo: () => {
        const [next, ...rest] = get().future;
        if (!next) {
          return;
        }
        set((state) => {
          const items = reconcileImageUploadItems(
            reconcileOrphanedSlots(
              reconcileCompletedSlots(next.items, state.completedSlots),
              slotJobs,
              state.completedSlots
            )
          );
          const restoredIds = new Set<string>();
          for (const item of items) {
            restoredIds.add(item.id);
            const mapped = placedRecoverableSlotByItemId.get(item.id);
            if (mapped) {
              restoredIds.add(mapped);
            }
          }
          const recoverableCompletions = state.recoverableCompletions.filter(
            (entry) => !restoredIds.has(entry.slotId)
          );
          return {
            ...next,
            items,
            itemsById: indexItems(items),
            recoverableCompletions,
            structureVersion: state.structureVersion + 1,
            past: [...state.past, snapshot()],
            future: rest,
            revision: state.revision + 1,
            editingId: null
          };
        });
      }
    };
  });
  // Items reach the board on many paths (including direct `store.setState`
  // writes); numbering and re-indexing here covers them all while skipping
  // 60fps live geometry updates.
  store.subscribe((state, previous) => {
    if (
      inGeometryUpdate ||
      (state.items === previous.items && state.relationships === previous.relationships)
    ) {
      return;
    }
    const patch: Partial<CreativeCanvasState> = {};
    if (state.items !== previous.items && state.itemsById === previous.itemsById) {
      patch.itemsById = indexItems(state.items);
      patch.structureVersion = state.structureVersion + 1;
    }
    const assigned = assignCanvasTags(state);
    if (assigned) {
      patch.tags = assigned.tags;
      patch.nextTag = assigned.nextTag;
      patch.revision = state.revision + 1;
    }
    if (Object.keys(patch).length > 0) {
      store.setState(patch);
    }
  });
  return store;
};

export const CreativeCanvasStoreContext =
  createContext<StoreApi<CreativeCanvasState> | null>(null);

export const useCreativeCanvasStoreApi = (): StoreApi<CreativeCanvasState> => {
  const store = useContext(CreativeCanvasStoreContext);
  if (!store) {
    throw new Error("useCreativeCanvas must be used inside CreativeCanvasStoreContext");
  }
  return store;
};

export const useCreativeCanvas = <T,>(
  selector: (state: CreativeCanvasState) => T
): T => useStore(useCreativeCanvasStoreApi(), selector);
