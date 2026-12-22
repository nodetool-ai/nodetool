/**
 * Creative canvas document store (prototype).
 *
 * One store per open board, delivered through `CreativeCanvasStoreContext`.
 * Undo snapshots cover layout and decisions. Results that arrive into a
 * reserved slot are written into every snapshot so undo never resurrects an
 * empty slot or discards a finished result.
 */

import { createContext, useContext } from "react";
import { createStore, useStore, type StoreApi } from "zustand";

import type {
  CanvasDocument,
  CanvasItem,
  CanvasRelationship,
  CanvasTool,
  GenerationRequest,
  StoryboardShotItem
} from "./types";
import { newId } from "./layout";

interface Snapshot {
  items: CanvasItem[];
  relationships: CanvasRelationship[];
  requests: GenerationRequest[];
}

export type CanvasSaveStatus = "idle" | "saving" | "saved" | "error";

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
  past: Snapshot[];
  future: Snapshot[];

  /** Push the current document onto the undo stack. */
  checkpoint: () => void;
  /** Restore dragged positions and pop the matching drag checkpoint without adding an undo step. */
  revertDrag: (positions: Record<string, { x: number; y: number }>) => void;
  addItems: (items: CanvasItem[], relationships?: CanvasRelationship[]) => void;
  updateItem: (id: string, patch: Partial<CanvasItem>, history?: boolean) => void;
  /** Apply live position changes during a drag; call `checkpoint` first. */
  setPositions: (positions: Record<string, { x: number; y: number }>) => void;
  setSize: (id: string, width: number, height: number) => void;
  /** Sync measured DOM height for auto-sized items without history or revision bump. */
  setMeasuredHeight: (id: string, height: number) => void;
  removeItems: (ids: string[]) => void;
  addRelationship: (relationship: CanvasRelationship) => void;
  updateRelationship: (id: string, patch: Partial<CanvasRelationship>) => void;
  removeRelationships: (ids: string[]) => void;
  addRequest: (
    request: GenerationRequest,
    items: CanvasItem[],
    relationships: CanvasRelationship[]
  ) => void;
  /** Replace a slot with its result without creating an undo step. */
  fillSlot: (slotId: string, result: CanvasItem) => void;
  /**
   * Reconcile the `storyboard-shot` child items owned by a strip without
   * pushing an undo snapshot. Preserves existing decision metadata, selection
   * for surviving shots, and any relationships targeting their deterministic ids.
   */
  syncStoryboardShots: (
    stripId: string,
    shots: StoryboardShotItem[],
    stripSize?: { width: number; height: number }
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

export const emptyDocument = (id: string, projectId?: string): CanvasDocument => ({
  id,
  title: "Untitled canvas",
  revision: 0,
  projectId,
  updatedAt: new Date().toISOString(),
  items: [],
  relationships: [],
  requests: [],
  tags: {},
  nextTag: 1,
  viewport: { x: 0, y: 0, zoom: 1 }
});

export const serializeDocument = (state: CreativeCanvasState): CanvasDocument => ({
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
});

/** Give a number to every item and arrow that has none. Null when none do. */
const assignTags = (
  state: Pick<CanvasDocument, "items" | "relationships" | "tags" | "nextTag">
): Pick<CanvasDocument, "tags" | "nextTag"> | null => {
  const untagged = [
    ...state.items,
    ...state.relationships.filter((rel) => rel.type === "annotation")
  ].filter(({ id }) => state.tags[id] === undefined);
  if (untagged.length === 0) {
    return null;
  }
  const tags = { ...state.tags };
  let nextTag = state.nextTag;
  for (const { id } of untagged) {
    tags[id] = nextTag++;
  }
  return { tags, nextTag };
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
  const store = createStore<CreativeCanvasState>()((set, get) => {
    const snapshot = (): Snapshot => {
      const { items, relationships, requests } = get();
      return { items, relationships, requests };
    };
    const commit = (patch: Partial<CreativeCanvasState>): void => {
      set((state) => ({
        past: [...state.past, snapshot()].slice(-HISTORY_LIMIT),
        future: [],
        revision: state.revision + 1,
        ...patch
      }));
    };

    return {
      ...doc,
      ...assignTags(doc),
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
      past: [],
      future: [],

      checkpoint: () =>
        set((state) => ({
          past: [...state.past, snapshot()].slice(-HISTORY_LIMIT),
          future: []
        })),

      revertDrag: (positions) =>
        set((state) => ({
          items: state.items.map((item) =>
            positions[item.id] ? { ...item, ...positions[item.id] } : item
          ),
          past: state.past.length > 0 ? state.past.slice(0, -1) : state.past
        })),

      addItems: (items, relationships = []) =>
        commit({
          items: [...get().items, ...items],
          relationships: [...get().relationships, ...relationships]
        }),

      updateItem: (id, patch, history = true) => {
        const items = get().items.map((item) =>
          item.id === id ? ({ ...item, ...patch } as CanvasItem) : item
        );
        if (history) {
          commit({ items });
        } else {
          set((state) => ({ items, revision: state.revision + 1 }));
        }
      },

      setPositions: (positions) =>
        set((state) => ({
          revision: state.revision + 1,
          items: state.items.map((item) =>
            positions[item.id] ? { ...item, ...positions[item.id] } : item
          )
        })),

      setSize: (id, width, height) =>
        set((state) => ({
          revision: state.revision + 1,
          items: state.items.map((item) =>
            item.id === id ? { ...item, width, height } : item
          )
        })),

      setMeasuredHeight: (id, height) => {
        const measured = Math.ceil(height);
        const current = get().items.find((item) => item.id === id);
        if (!current || Math.abs(current.height - measured) <= 2) {
          return;
        }
        set((state) => ({
          items: state.items.map((item) =>
            item.id === id ? { ...item, height: measured } : item
          )
        }));
      },

      removeItems: (ids) => {
        const doomed = withAttached(get().items, ids);
        commit({
          items: get().items.filter((item) => !doomed.has(item.id)),
          relationships: get().relationships.filter(
            (rel) => !doomed.has(rel.source) && !doomed.has(rel.target)
          ),
          selectedIds: get().selectedIds.filter((id) => !doomed.has(id))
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

      removeRelationships: (ids) =>
        commit({
          relationships: get().relationships.filter((rel) => !ids.includes(rel.id))
        }),

      addRequest: (request, items, relationships) =>
        commit({
          requests: [...get().requests, request],
          items: [...get().items, ...items],
          relationships: [...get().relationships, ...relationships]
        }),

      fillSlot: (slotId, result) => {
        const replace = (items: CanvasItem[]): CanvasItem[] =>
          items.map((item) => (item.id === slotId ? result : item));
        set((state) => ({
          revision: state.revision + 1,
          items: replace(state.items),
          past: state.past.map((s) => ({ ...s, items: replace(s.items) })),
          future: state.future.map((s) => ({ ...s, items: replace(s.items) }))
        }));
      },

      syncStoryboardShots: (stripId, shots, stripSize) => {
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

        if (!sizeChanged && !shotsChanged) {
          return;
        }

        const nextShotIds = new Set(reconciled.map((s) => s.id));
        const removedShotIds = new Set(
          existingShots.filter((s) => !nextShotIds.has(s.id)).map((s) => s.id)
        );

        const nextItems: CanvasItem[] = [];
        for (const item of state.items) {
          if (item.type === "storyboard-shot" && item.stripId === stripId) {
            continue;
          }
          if (item.id === stripId && stripSize) {
            nextItems.push({ ...item, width: stripSize.width, height: stripSize.height });
          } else {
            nextItems.push(item);
          }
        }
        nextItems.push(...reconciled);

        const nextSelectedIds =
          removedShotIds.size > 0
            ? state.selectedIds.filter((id) => !removedShotIds.has(id))
            : state.selectedIds;

        set({
          items: nextItems,
          selectedIds: nextSelectedIds
        });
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
        set((state) => ({
          ...previous,
          past: past.slice(0, -1),
          future: [snapshot(), ...state.future],
          revision: state.revision + 1,
          editingId: null
        }));
      },
      redo: () => {
        const [next, ...rest] = get().future;
        if (!next) {
          return;
        }
        set((state) => ({
          ...next,
          past: [...state.past, snapshot()],
          future: rest,
          revision: state.revision + 1,
          editingId: null
        }));
      }
    };
  });
  // Items reach the board on many paths; numbering them here covers them all.
  store.subscribe((state, previous) => {
    if (state.items === previous.items && state.relationships === previous.relationships) {
      return;
    }
    const assigned = assignTags(state);
    if (assigned) {
      store.setState({ ...assigned, revision: state.revision + 1 });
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
