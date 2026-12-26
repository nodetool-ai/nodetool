/**
 * Creative canvas prototype: a free board for media, text and ink where the
 * person and the generator work side by side. Layout changes never start
 * generation; only an action with a stated output count does.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Background,
  BackgroundVariant,
  MarkerType,
  ReactFlow,
  useReactFlow,
  type EdgeChange,
  type NodeChange
} from "@xyflow/react";
import { useTheme } from "@mui/material/styles";

import { AgentPresenceLayer } from "./AgentPresenceLayer";
import { withAgentPresence } from "./agentPresence";
import { createCanvasAgentHandler, setCanvasAgentHandler } from "./canvasAgentBridge";
import {
  isCanvasItemHidden,
  useCreativeCanvas,
  useCreativeCanvasStoreApi
} from "./CreativeCanvasStore";
import { canvasEdgeTypes, type CanvasEdge } from "./CanvasEdges";
import { canvasNodeTypes, type CanvasNode } from "./CanvasNodes";
import { CanvasInkLayer } from "./CanvasInkLayer";
import {
  CanvasBottomComposer,
  PromptComposer,
  SelectionBar
} from "./CanvasSelectionUi";
import { CanvasTagLayer } from "./CanvasTagLayer";
import { CanvasToolbar } from "./CanvasToolbar";
import { Z_ORDER } from "./canvasCapture";
import { openLinkedItemInTab } from "./LinkedNodeView";
import {
  CanvasLinkedStoryboards,
  SCENE_LANE_PADDING_X,
  SHOT_PITCH,
  STRIP_BODY_PADDING,
  computeStripLayout,
  persistStoryboard
} from "./StoryboardStripNode";
import { isInlineEditableLinked } from "./linkedEdits";
import { addImageFiles, groupSelection, loadSampleBoard, pinNoteAt, setDecision } from "./commands";
import { dropNodeToolPayload } from "./dropHandler";
import { cancelCanvasGenerations, cancelSlotGeneration } from "./generation";
import { absoluteRect, boundsOf, contains, newId, shotAtPoint } from "./layout";
import { placeInShot, type ShotStillSource } from "./placeInShot";
import type {
  CanvasDocument,
  CanvasItem,
  ImageItem,
  LinkedItem,
  NoteItem,
  StoryboardStripItem,
  TextItem
} from "./types";
import { useIsDarkMode } from "../../hooks/useIsDarkMode";
import { useGlobalCombo } from "../../stores/KeyPressedStore";
import { useNotificationStore } from "../../stores/NotificationStore";
import { useStoryboardStore } from "../../stores/storyboard/StoryboardStore";
import { isEditableElement } from "../../utils/browser";
import { getErrorMessage } from "../../utils/errorHandling";
import { Box, FlexColumn, FlexRow, MOTION, SPACING, Text, Z_INDEX, reducedMotion } from "../ui_primitives";
import { EditorButton } from "../editor_ui";

/** Items a note can be pinned to. On a group or a strip it is a loose note. */
const PINNABLE = new Set<CanvasItem["type"]>([
  "image",
  "svg",
  "linked",
  "storyboard-shot",
  "slot"
]);

/** Items whose height follows their content. */
const MEASURES_ITSELF = new Set<CanvasItem["type"]>(["text", "note", "take"]);

/** Agent items land one after another, once the cursor has reached them. */
const FRESH_LEAD_MS = 200;
const FRESH_STAGGER_MS = 90;
const FRESH_STAGGER_MAX = 8;

const freshStyle = (order: number): React.CSSProperties =>
  ({
    "--fresh-delay": `${FRESH_LEAD_MS + Math.min(order, FRESH_STAGGER_MAX) * FRESH_STAGGER_MS}ms`
  }) as React.CSSProperties;

/** React Flow positions the node wrapper, so the entrance animates its child. */
const freshItemSx = {
  "@keyframes canvas-item-in": {
    from: { opacity: 0, transform: "scale(0.94) translateY(8px)" },
    to: { opacity: 1, transform: "none" }
  },
  "@keyframes canvas-ink-in": {
    from: { strokeDashoffset: 1 },
    to: { strokeDashoffset: 0 }
  },
  "& .react-flow__node.agent-fresh:not(.react-flow__node-ink) > *": {
    animation: `canvas-item-in ${MOTION.slow} both`,
    animationDelay: "var(--fresh-delay)",
    ...reducedMotion({ animation: "none" })
  },
  // Agent strokes are drawn, not dropped in. `pathLength` is 1 on the path.
  "& .react-flow__node-ink.agent-fresh path": {
    strokeDasharray: 1,
    animation: `canvas-ink-in ${MOTION.slow} both`,
    animationDelay: "var(--fresh-delay)",
    ...reducedMotion({ animation: "none", strokeDasharray: "none" })
  }
} as const;

const toNode = (
  item: CanvasItem,
  selected: boolean,
  freshOrder?: number,
  dimmed?: boolean
): CanvasNode => {
  const autoHeight = MEASURES_ITSELF.has(item.type);
  const style: React.CSSProperties | undefined =
    item.type === "ink" || dimmed || freshOrder !== undefined
      ? {
          ...(item.type === "ink" ? { pointerEvents: "none" } : undefined),
          ...(dimmed ? { opacity: 0.55 } : undefined),
          ...(freshOrder === undefined ? undefined : freshStyle(freshOrder))
        }
      : undefined;
  return {
    id: item.id,
    type: item.type,
    position: { x: item.x, y: item.y },
    parentId: item.parentId,
    data: { item },
    width: item.width,
    height: autoHeight ? undefined : item.height,
    // Without a known size React Flow hides the node until it has measured it
    // again. That is one frame per new line of text, in which the hidden field
    // loses the keys typed and sometimes the focus.
    measured: autoHeight ? { width: item.width, height: item.height } : undefined,
    selected,
    zIndex: Z_ORDER[item.type],
    className: freshOrder === undefined ? undefined : "agent-fresh",
    style,
    // Notes and text are edited in place, so a drag must not start on a click
    // inside an active editor; the textarea itself carries `nodrag`.
    draggable: true,
    // Storyboard shots belong to their strip and cannot be deleted independently.
    deletable: item.type !== "storyboard-shot"
  };
};

interface CachedCanvasNode {
  item: CanvasItem;
  selected: boolean;
  freshOrder: number | undefined;
  dimmed: boolean;
  node: CanvasNode;
}

interface CachedCanvasEdge {
  rel: CanvasDocument["relationships"][number];
  selected: boolean;
  label: string | undefined;
  markerEnd: CanvasEdge["markerEnd"];
  edge: CanvasEdge;
}

const isDroppablePicture = (item: CanvasItem | undefined): item is ImageItem | LinkedItem =>
  Boolean(
    item &&
      (item.type === "image" ||
        (item.type === "linked" &&
          item.kind === "asset" &&
          Boolean(item.contentType?.startsWith("image/"))))
  );

const dragClientPoint = (event: MouseEvent | TouchEvent): { x: number; y: number } | null => {
  if ("clientX" in event) {
    return { x: event.clientX, y: event.clientY };
  }
  const touch = event.changedTouches[0] ?? event.touches[0];
  return touch ? { x: touch.clientX, y: touch.clientY } : null;
};

const BLOCKING_INTERACTIVE_SELECTOR =
  'input, textarea, select, [contenteditable], [role="dialog"], [role="menu"], [role="listbox"], [role="combobox"]';

const ACTIVATABLE_CONTROL_SELECTOR =
  'button, a[href], summary, [role="button"], [role="link"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="tab"], [role="checkbox"], [role="switch"], [role="radio"], [role="option"], [role="slider"]';

const isActivationKey = (event: KeyboardEvent | undefined): boolean => {
  if (!event) {
    return true;
  }
  const key = event.key.toLowerCase();
  return key === "enter" || key === " " || key === "space" || key === "spacebar";
};

const matchesInteractiveControl = (
  node: EventTarget | null | undefined,
  selector: string
): boolean => {
  if (!(node instanceof Element)) {
    return false;
  }
  if (node.classList.contains("react-flow__node")) {
    return false;
  }
  return node.closest(selector) !== null;
};

const isBlockingElement = (node: EventTarget | null | undefined): boolean => {
  if (!(node instanceof Element)) {
    return false;
  }
  if (isEditableElement(node)) {
    return true;
  }
  return matchesInteractiveControl(node, BLOCKING_INTERACTIVE_SELECTOR);
};

const isInteractiveTarget = (
  target: EventTarget | null | undefined,
  event?: KeyboardEvent
): boolean => {
  if (isBlockingElement(target) || isBlockingElement(document.activeElement)) {
    return true;
  }
  if (
    isActivationKey(event) &&
    (matchesInteractiveControl(target, ACTIVATABLE_CONTROL_SELECTOR) ||
      matchesInteractiveControl(document.activeElement, ACTIVATABLE_CONTROL_SELECTOR))
  ) {
    return true;
  }
  return false;
};

const isEditableTarget = (target: EventTarget | null): boolean =>
  target instanceof Element && isEditableElement(target);

export const CreativeCanvas = ({ active = true }: { active?: boolean }): React.ReactElement => {
  const theme = useTheme();
  const isDarkMode = useIsDarkMode();
  const store = useCreativeCanvasStoreApi();
  const items = useCreativeCanvas((state) => state.items);
  const itemsById = useCreativeCanvas((state) => state.itemsById);
  const hiddenParentIds = useCreativeCanvas((state) => state.hiddenParentIds);
  const structureVersion = useCreativeCanvas((state) => state.structureVersion);
  const relationships = useCreativeCanvas((state) => state.relationships);
  const requests = useCreativeCanvas((state) => state.requests);
  const selectedIds = useCreativeCanvas((state) => state.selectedIds);
  const freshItems = useCreativeCanvas((state) => state.freshItems);
  const dropTargetShotId = useCreativeCanvas((state) => state.dropTargetShotId);
  const tool = useCreativeCanvas((state) => state.tool);
  const { screenToFlowPosition, fitView, getViewport, setViewport } = useReactFlow();
  const [selectedEdgeIds, setSelectedEdgeIds] = useState<string[]>([]);
  const [prefill, setPrefill] = useState<{ prompt: string; count: number } | null>(null);
  const [loadingSample, setLoadingSample] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [draggingPictureId, setDraggingPictureId] = useState<string | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const frameDrag = useRef<Map<string, string[]>>(new Map());
  const pictureDragOrigin = useRef<{ id: string; x: number; y: number } | null>(null);
  const lastPointer = useRef<{ x: number; y: number } | null>(null);
  const nodeCacheRef = useRef<Map<string, CachedCanvasNode>>(new Map());
  const edgeCacheRef = useRef<Map<string, CachedCanvasEdge>>(new Map());
  const storyboardIdsRef = useRef<string[]>([]);
  const [initialViewport] = useState(() => store.getState().viewport);

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const selectedEdgeSet = useMemo(() => new Set(selectedEdgeIds), [selectedEdgeIds]);
  const storyboardIds = useMemo(() => {
    void structureVersion;
    const seen = new Set<string>();
    const ids: string[] = [];
    for (const item of store.getState().items) {
      if (
        (item.type === "storyboard-strip" || item.type === "take") &&
        !seen.has(item.storyboardId)
      ) {
        seen.add(item.storyboardId);
        ids.push(item.storyboardId);
      }
    }
    const prev = storyboardIdsRef.current;
    if (prev.length === ids.length && prev.every((id, index) => id === ids[index])) {
      return prev;
    }
    storyboardIdsRef.current = ids;
    return ids;
  }, [structureVersion, store]);
  const nodes = useMemo(() => {
    const visible = items.filter(
      (item) => !isCanvasItemHidden(item, itemsById, hiddenParentIds)
    );
    const ordered = [...visible].sort((a, b) => {
      // Parents must precede children for React Flow.
      if (a.parentId === b.id) {
        return 1;
      }
      if (b.parentId === a.id) {
        return -1;
      }
      return Z_ORDER[a.type] - Z_ORDER[b.type];
    });
    const prevCache = nodeCacheRef.current;
    const nextCache = new Map<string, CachedCanvasNode>();
    const result = ordered.map((item) => {
      const selected = selectedSet.has(item.id);
      const freshOrder = freshItems[item.id];
      const dimmed = draggingPictureId === item.id && dropTargetShotId !== null;
      const cached = prevCache.get(item.id);
      if (
        cached &&
        cached.item === item &&
        cached.selected === selected &&
        cached.freshOrder === freshOrder &&
        cached.dimmed === dimmed
      ) {
        nextCache.set(item.id, cached);
        return cached.node;
      }
      const node = toNode(item, selected, freshOrder, dimmed);
      nextCache.set(item.id, { item, selected, freshOrder, dimmed, node });
      return node;
    });
    nodeCacheRef.current = nextCache;
    return result;
  }, [items, itemsById, hiddenParentIds, selectedSet, freshItems, draggingPictureId, dropTargetShotId]);

  const visibleNodeIds = useMemo(
    () => new Set(nodes.map((node) => node.id)),
    [nodes]
  );

  // A step always shows where it came from. A group of results gets one line
  // from each source, to its first result, until one of them is selected.
  const laterResults = useMemo(() => {
    void structureVersion;
    const byId = store.getState().itemsById;
    const ids = new Set<string>();
    for (const request of requests) {
      let sawFirst = false;
      for (const id of request.slotIds) {
        if (byId[id] !== undefined) {
          if (sawFirst) {
            ids.add(id);
          } else {
            sawFirst = true;
          }
        }
      }
    }
    return ids;
  }, [structureVersion, requests, store]);

  const annotationMarker = useMemo(
    () => ({
      type: MarkerType.ArrowClosed,
      width: 16,
      height: 16,
      color: theme.vars.palette.error.main as string
    }),
    [theme.vars.palette.error.main]
  );
  const derivedMarker = useMemo(
    () => ({
      type: MarkerType.ArrowClosed,
      width: 12,
      height: 12,
      color: theme.vars.palette.text.secondary as string
    }),
    [theme.vars.palette.text.secondary]
  );

  const edges = useMemo<CanvasEdge[]>(() => {
    const prevCache = edgeCacheRef.current;
    const nextCache = new Map<string, CachedCanvasEdge>();
    const result: CanvasEdge[] = [];
    for (const rel of relationships) {
      if (!visibleNodeIds.has(rel.source) || !visibleNodeIds.has(rel.target)) {
        continue;
      }
      const visible =
        rel.type === "annotation" ||
        selectedSet.has(rel.source) ||
        selectedSet.has(rel.target) ||
        !laterResults.has(rel.target);
      if (!visible) {
        continue;
      }
      const selected = selectedEdgeSet.has(rel.id);
      const label =
        rel.type === "annotation" ||
        selectedSet.has(rel.source) ||
        selectedSet.has(rel.target)
          ? rel.label
          : undefined;
      const markerEnd = rel.type === "annotation" ? annotationMarker : derivedMarker;
      const cached = prevCache.get(rel.id);
      if (
        cached &&
        cached.rel === rel &&
        cached.selected === selected &&
        cached.label === label &&
        cached.markerEnd === markerEnd
      ) {
        nextCache.set(rel.id, cached);
        result.push(cached.edge);
        continue;
      }
      const edge: CanvasEdge = {
        id: rel.id,
        source: rel.source,
        target: rel.target,
        type: "relationship",
        selected,
        data: { kind: rel.type, label },
        selectable: rel.type === "annotation",
        markerEnd,
        zIndex: Z_INDEX.dropdown
      };
      nextCache.set(rel.id, { rel, selected, label, markerEnd, edge });
      result.push(edge);
    }
    edgeCacheRef.current = nextCache;
    return result;
  }, [
    relationships,
    visibleNodeIds,
    selectedSet,
    selectedEdgeSet,
    laterResults,
    annotationMarker,
    derivedMarker
  ]);

  const onNodesChange = useCallback(
    (changes: NodeChange<CanvasNode>[]) => {
      const state = store.getState();
      const byId = state.itemsById;
      const positions: Record<string, { x: number; y: number }> = {};
      let selection: Set<string> | null = null;
      for (const change of changes) {
        if (change.type === "select") {
          selection ??= new Set(state.selectedIds);
          if (change.selected) {
            selection.add(change.id);
          } else {
            selection.delete(change.id);
          }
          continue;
        }
        if (change.type === "position" && change.position) {
          const item = byId[change.id];
          if (!item) {
            continue;
          }
          positions[change.id] = change.position;
          // A frame carries the items that sit inside it.
          const carried = frameDrag.current.get(change.id);
          if (carried) {
            const dx = change.position.x - item.x;
            const dy = change.position.y - item.y;
            for (const id of carried) {
              const child = byId[id];
              if (child && !positions[id]) {
                positions[id] = { x: child.x + dx, y: child.y + dy };
              }
            }
          }
        } else if (change.type === "dimensions" && change.dimensions) {
          const item = byId[change.id];
          if (!item) {
            continue;
          }
          const { width, height } = change.dimensions;
          if (MEASURES_ITSELF.has(item.type) && !change.resizing) {
            if (typeof height === "number" && height > 0) {
              state.setMeasuredHeight(change.id, height);
            }
          } else if (Math.abs(item.width - width) > 0.5 || Math.abs(item.height - height) > 0.5) {
            state.setSize(change.id, width, height);
          }
        }
      }
      if (Object.keys(positions).length > 0) {
        state.setPositions(positions);
      }
      if (selection) {
        const next = selection;
        state.setSelection(state.items.filter((item) => next.has(item.id)).map((item) => item.id));
      }
    },
    [store]
  );

  const onEdgesChange = useCallback((changes: EdgeChange<CanvasEdge>[]) => {
    const selects = changes.filter((change) => change.type === "select");
    if (selects.length > 0) {
      setSelectedEdgeIds((current) => {
        const next = new Set(current);
        for (const change of selects) {
          if (change.type === "select") {
            if (change.selected) {
              next.add(change.id);
            } else {
              next.delete(change.id);
            }
          }
        }
        return [...next];
      });
    }
  }, []);

  const dragFlowPoint = useCallback(
    (
      event: MouseEvent | TouchEvent,
      item: CanvasItem,
      allItems: readonly CanvasItem[]
    ): { x: number; y: number } => {
      const client = dragClientPoint(event);
      if (client) {
        return screenToFlowPosition(client);
      }
      const rect = absoluteRect(item, allItems);
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    },
    [screenToFlowPosition]
  );

  const onNodeDragStart = useCallback(
    (_event: MouseEvent | TouchEvent, node: CanvasNode, dragged: CanvasNode[]) => {
      const state = store.getState();
      state.checkpoint();
      state.setDropTargetShotId(null);
      frameDrag.current.clear();
      const draggedIds = new Set(dragged.map((n) => n.id));
      const draggedFrames = dragged
        .map((n) => state.itemsById[n.id])
        .filter((item): item is CanvasItem => item?.type === "frame");
      if (draggedFrames.length > 0) {
        const rootCandidates = state.items.filter(
          (candidate) => !candidate.parentId && !draggedIds.has(candidate.id)
        );
        for (const item of draggedFrames) {
          const itemArea = item.width * item.height;
          const inside: string[] = [];
          for (const candidate of rootCandidates) {
            if (
              contains(item, candidate) &&
              (candidate.type !== "frame" || candidate.width * candidate.height < itemArea)
            ) {
              inside.push(candidate.id);
            }
          }
          frameDrag.current.set(item.id, inside);
        }
      }

      if (dragged.length === 1) {
        const single = state.itemsById[node.id];
        if (isDroppablePicture(single)) {
          pictureDragOrigin.current = { id: single.id, x: single.x, y: single.y };
          setDraggingPictureId(single.id);
          return;
        }
      }
      pictureDragOrigin.current = null;
      setDraggingPictureId(null);
    },
    [store]
  );

  const onNodeDrag = useCallback(
    (event: MouseEvent | TouchEvent, node: CanvasNode, dragged: CanvasNode[]) => {
      const origin = pictureDragOrigin.current;
      const state = store.getState();
      if (!origin || origin.id !== node.id || dragged.length !== 1) {
        if (state.dropTargetShotId !== null) {
          state.setDropTargetShotId(null);
        }
        return;
      }
      const draggedItem = state.itemsById[node.id];
      if (!isDroppablePicture(draggedItem)) {
        state.setDropTargetShotId(null);
        return;
      }
      const point = dragFlowPoint(event, draggedItem, state.items);
      const hit = shotAtPoint(state.items, point);
      state.setDropTargetShotId(hit?.id ?? null);
    },
    [store, dragFlowPoint]
  );

  const onNodeDragStop = useCallback(
    (event: MouseEvent | TouchEvent, node: CanvasNode, dragged: CanvasNode[]) => {
      frameDrag.current.clear();
      const origin = pictureDragOrigin.current;
      pictureDragOrigin.current = null;
      setDraggingPictureId(null);

      const state = store.getState();
      const hadDropTarget = state.dropTargetShotId !== null;
      state.setDropTargetShotId(null);

      const draggedItem = state.itemsById[node.id];
      if (origin && origin.id === node.id && dragged.length === 1 && isDroppablePicture(draggedItem)) {
        const moved = Math.hypot(draggedItem.x - origin.x, draggedItem.y - origin.y) >= 2;
        if (hadDropTarget || moved) {
          const point = dragFlowPoint(event, draggedItem, state.items);
          const targetShot = shotAtPoint(state.items, point);
          if (targetShot) {
            state.revertDrag({ [origin.id]: { x: origin.x, y: origin.y } });
            const source: ShotStillSource =
              draggedItem.type === "image"
                ? { kind: "image-item", item: draggedItem }
                : { kind: "asset", assetId: draggedItem.refId, linkedItemId: draggedItem.id };
            void placeInShot({
              storyboardId: targetShot.storyboardId,
              shotId: targetShot.shotId,
              source,
              projectId: state.projectId,
              canvasStore: store,
              shotNodeId: targetShot.id
            }).catch((err: unknown) => {
              useNotificationStore.getState().addNotification({
                type: "error",
                alert: true,
                dismissable: true,
                content: getErrorMessage(err, "Could not place image in shot")
              });
            });
            return;
          }
        }
      }

      if (!draggedItem || draggedItem.type !== "storyboard-shot") {
        return;
      }
      const stripCandidate = state.itemsById[draggedItem.stripId];
      const strip: StoryboardStripItem | undefined =
        stripCandidate?.type === "storyboard-strip" ? stripCandidate : undefined;
      if (!strip) {
        return;
      }
      const board = useStoryboardStore.getState().boards[draggedItem.storyboardId];
      if (!board) {
        return;
      }
      const layout = computeStripLayout(strip, board);
      const expandedScenes = layout.scenes.filter((scene) => !scene.collapsed);
      if (expandedScenes.length === 0) {
        return;
      }
      const cx = draggedItem.x + draggedItem.width / 2;
      const cy = draggedItem.y + draggedItem.height / 2;
      const targetScene =
        expandedScenes.find((scene) => cy >= scene.top && cy <= scene.top + scene.height) ??
        expandedScenes.reduce((closest, candidate) => {
          const bestDist = Math.abs(cy - (closest.top + closest.height / 2));
          const candDist = Math.abs(cy - (candidate.top + candidate.height / 2));
          return candDist < bestDist ? candidate : closest;
        });

      const currentSceneId = draggedItem.sceneId ?? null;
      const currentScene = expandedScenes.find((scene) => scene.sceneId === currentSceneId);
      const currentIndex =
        currentScene?.group.shots.findIndex((shot) => shot.id === draggedItem.shotId) ?? -1;

      const relX = cx - (STRIP_BODY_PADDING + SCENE_LANE_PADDING_X);
      const rawIndex = Math.max(0, Math.floor(relX / SHOT_PITCH));
      const sameScene = targetScene.sceneId === currentSceneId;
      const maxIndex = sameScene
        ? Math.max(0, targetScene.shotCount - 1)
        : targetScene.shotCount;
      const targetIndex = Math.min(rawIndex, maxIndex);

      if (!sameScene || targetIndex !== currentIndex) {
        useStoryboardStore
          .getState()
          .moveShot(draggedItem.storyboardId, draggedItem.shotId, targetScene.sceneId, targetIndex);
        void persistStoryboard(draggedItem.storyboardId);
      } else {
        // Snap the shot cleanly back to its slot if it did not change slot.
        state.syncStoryboardShots(
          strip.id,
          layout.shots,
          {
            width: layout.width,
            height: layout.height
          },
          layout.hiddenShotIds
        );
      }
    },
    [store, dragFlowPoint]
  );

  const onDelete = useCallback(
    ({ nodes: deletedNodes, edges: deletedEdges }: { nodes: CanvasNode[]; edges: CanvasEdge[] }) => {
      const state = store.getState();
      const deletableNodes = deletedNodes.filter(
        (node) => node.data.item.type !== "storyboard-shot"
      );
      for (const deletedNode of deletableNodes) {
        if (deletedNode.data.item.type === "slot") {
          cancelSlotGeneration(deletedNode.id);
        }
      }
      const itemIds = deletableNodes.map((node) => node.id);
      const relationshipIds = deletedEdges.map((edge) => edge.id);
      if (itemIds.length > 0 || relationshipIds.length > 0) {
        state.removeItemsAndRelationships(itemIds, relationshipIds);
      }
    },
    [store]
  );

  // Abort any in-flight image generations when this canvas unmounts and mark
  // interrupted active slots retryable so reload never shows a dead spinner.
  useEffect(
    () => () => {
      const state = store.getState();
      const slotIds = new Set<string>();
      for (const item of state.items) {
        if (item.type === "slot") {
          slotIds.add(item.id);
        }
      }
      for (const snap of state.past) {
        for (const item of snap.items) {
          if (item.type === "slot") {
            slotIds.add(item.id);
          }
        }
      }
      for (const snap of state.future) {
        for (const item of snap.items) {
          if (item.type === "slot") {
            slotIds.add(item.id);
          }
        }
      }
      cancelCanvasGenerations([...slotIds], store);
    },
    [store]
  );

  const createTextAt = useCallback(
    (kind: "text" | "note", position: { x: number; y: number }) => {
      const item: TextItem | NoteItem =
        kind === "text"
          ? { id: newId(), type: "text", x: position.x, y: position.y - 14, width: 320, height: 32, content: "", createdBy: "user" }
          : { id: newId(), type: "note", x: position.x - 110, y: position.y - 50, width: 220, height: 120, content: "", createdBy: "user" };
      const state = store.getState();
      state.addItems([item]);
      state.setSelection([item.id]);
      state.setEditing(item.id);
      state.setTool("select");
    },
    [store]
  );

  const onPaneClick = useCallback(
    (event: React.MouseEvent) => {
      const state = store.getState();
      if (state.tool === "text" || state.tool === "note") {
        createTextAt(state.tool, screenToFlowPosition({ x: event.clientX, y: event.clientY }));
        return;
      }
      state.setComposerOpen(false);
    },
    [store, createTextAt, screenToFlowPosition]
  );

  const onNodeClick = useCallback(
    (event: React.MouseEvent, node: CanvasNode) => {
      const { tool: active } = store.getState();
      // A take writes notes on its own picture.
      if ((active !== "text" && active !== "note") || node.data.item.type === "take") {
        return;
      }
      const at = screenToFlowPosition({ x: event.clientX, y: event.clientY });
      if (active === "note" && PINNABLE.has(node.data.item.type)) {
        pinNoteAt(store, node.id, at);
      } else {
        createTextAt(active, at);
      }
    },
    [store, createTextAt, screenToFlowPosition]
  );

  const onDoubleClick = useCallback(
    (event: React.MouseEvent) => {
      const target = event.target as HTMLElement;
      if (target.classList.contains("react-flow__pane")) {
        createTextAt("text", screenToFlowPosition({ x: event.clientX, y: event.clientY }));
      }
    },
    [createTextAt, screenToFlowPosition]
  );

  const openComposer = useCallback(
    (next?: { prompt: string; count: number }) => {
      setPrefill(next ?? null);
      const state = store.getState();
      state.setComposerOpen(true);
      // Keep the composer under the selection on screen: pan up if needed.
      const bounds = boundsOf(
        state.items
          .filter((item) => state.selectedIds.includes(item.id))
          .map((item) => absoluteRect(item, state.items))
      );
      if (!bounds) {
        return;
      }
      const vp = getViewport();
      const bottom = (bounds.y + bounds.height) * vp.zoom + vp.y;
      const limit = window.innerHeight * 0.5;
      const right = (bounds.x + bounds.width / 2) * vp.zoom + vp.x;
      const dx = right > window.innerWidth - 260 ? window.innerWidth - 260 - right : 0;
      if (bottom > limit || dx !== 0) {
        void setViewport(
          { x: vp.x + dx, y: vp.y - Math.max(0, bottom - limit), zoom: vp.zoom },
          { duration: 250 }
        );
      }
    },
    [store, getViewport, setViewport]
  );

  const onNodeDoubleClick = useCallback(
    (_event: React.MouseEvent, node: CanvasNode) => {
      const state = store.getState();
      const item = node.data.item;
      if (item.type === "text" || item.type === "note" || item.type === "ink") {
        state.setEditing(item.id);
      } else if (item.type === "linked") {
        if (isInlineEditableLinked(item)) {
          state.setEditing(item.id);
        } else {
          openLinkedItemInTab(item);
        }
      } else if (item.type === "image" || item.type === "storyboard-shot") {
        state.setSelection([item.id]);
        openComposer();
      }
    },
    [store, openComposer]
  );

  const dropPoint = useCallback((): { x: number; y: number } => {
    if (lastPointer.current) {
      return screenToFlowPosition(lastPointer.current);
    }
    const vp = getViewport();
    return { x: (-vp.x + window.innerWidth / 2) / vp.zoom - 180, y: (-vp.y + window.innerHeight / 2) / vp.zoom - 120 };
  }, [screenToFlowPosition, getViewport]);

  const onDrop = useCallback(
    (event: React.DragEvent) => {
      event.preventDefault();
      setDragOver(false);
      const position = screenToFlowPosition({ x: event.clientX, y: event.clientY });
      const dt = event.dataTransfer;
      void (async () => {
        try {
          const handled = await dropNodeToolPayload(store, dt, position);
          if (handled) {
            return;
          }
          const files = Array.from(dt.files);
          if (files.length > 0) {
            await addImageFiles(store, files, position);
            return;
          }
          const text = dt.getData("text/plain");
          if (text) {
            store.getState().addItems([
              { id: newId(), type: "text", x: position.x, y: position.y, width: 320, height: 32, content: text, createdBy: "user" }
            ]);
          }
        } catch (error: unknown) {
          useNotificationStore.getState().addNotification({
            type: "error",
            alert: true,
            dismissable: true,
            content: getErrorMessage(error, "Could not add dropped item to canvas")
          });
        }
      })();
    },
    [store, screenToFlowPosition]
  );

  // The agent gets a picture of exactly this much canvas.
  useEffect(() => {
    const box = boxRef.current;
    if (!box) {
      return;
    }
    const measure = (): void =>
      store.getState().setFrame({
        width: box.clientWidth,
        height: box.clientHeight,
        dark: isDarkMode
      });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => observer.disconnect();
  }, [store, isDarkMode]);

  // Let the agent drive this board through the ui_canvas_* tools.
  useEffect(() => {
    const id = store.getState().id;
    setCanvasAgentHandler(
      id,
      withAgentPresence(store, createCanvasAgentHandler(store, {
        fitToItems: (ids) => void fitView({ nodes: ids.map((nodeId) => ({ id: nodeId })), duration: 400, padding: 0.3 }),
        viewportCenter: () => {
          const vp = getViewport();
          return { x: (-vp.x + window.innerWidth / 2) / vp.zoom, y: (-vp.y + window.innerHeight / 2) / vp.zoom };
        }
      }))
    );
    return () => setCanvasAgentHandler(id, null);
  }, [store, fitView, getViewport]);

  // Paste images or text at the pointer.
  useEffect(() => {
    if (!active) {
      return;
    }
    const onPaste = (event: ClipboardEvent): void => {
      if (isEditableTarget(event.target) || !event.clipboardData) {
        return;
      }
      const files = Array.from(event.clipboardData.files);
      const hasImageFile = files.some((file) => file.type.startsWith("image/"));
      if (hasImageFile) {
        event.preventDefault();
        void addImageFiles(store, files, dropPoint()).catch((error: unknown) => {
          useNotificationStore.getState().addNotification({
            type: "error",
            alert: true,
            dismissable: true,
            content: getErrorMessage(error, "Could not paste image onto canvas")
          });
        });
        return;
      }
      const text = event.clipboardData.getData("text/plain");
      if (text) {
        event.preventDefault();
        const at = dropPoint();
        const item: TextItem = { id: newId(), type: "text", x: at.x, y: at.y, width: 320, height: 32, content: text, createdBy: "user" };
        store.getState().addItems([item]);
        store.getState().setSelection([item.id]);
        return;
      }
      if (files.length > 0) {
        event.preventDefault();
        void addImageFiles(store, files, dropPoint()).catch((error: unknown) => {
          useNotificationStore.getState().addNotification({
            type: "error",
            alert: true,
            dismissable: true,
            content: getErrorMessage(error, "Could not paste files onto canvas")
          });
        });
      }
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [active, store, dropPoint]);

  // Keyboard: registered through KeyPressedStore so focused buttons, links,
  // menus, and inert background tabs are never hijacked.
  const canvasTarget = useCallback(() => boxRef.current, []);
  const canvasComboOptions = useMemo(
    () => ({
      active,
      scope: "canvas" as const,
      target: canvasTarget,
      preventDefault: false
    }),
    [active, canvasTarget]
  );

  const canRunModifierShortcut = useCallback(
    (event?: KeyboardEvent): boolean => {
      const state = store.getState();
      if (state.editingId) {
        return false;
      }
      return !(
        isEditableTarget(event?.target ?? null) ||
        isEditableTarget(document.activeElement)
      );
    },
    [store]
  );

  const canRunCanvasShortcut = useCallback(
    (event?: KeyboardEvent): boolean => {
      const state = store.getState();
      if (state.editingId) {
        return false;
      }
      return !isInteractiveTarget(event?.target ?? null, event);
    },
    [store]
  );

  const handleUndoShortcut = useCallback(
    (event?: KeyboardEvent) => {
      if (!canRunModifierShortcut(event)) {
        return;
      }
      event?.preventDefault();
      store.getState().undo();
    },
    [canRunModifierShortcut, store]
  );

  const handleRedoShortcut = useCallback(
    (event?: KeyboardEvent) => {
      if (!canRunModifierShortcut(event)) {
        return;
      }
      event?.preventDefault();
      store.getState().redo();
    },
    [canRunModifierShortcut, store]
  );

  const handleToggleAgentShortcut = useCallback(
    (event?: KeyboardEvent) => {
      if (!canRunModifierShortcut(event)) {
        return;
      }
      event?.preventDefault();
      const state = store.getState();
      state.setAgentOpen(!state.agentOpen);
    },
    [canRunModifierShortcut, store]
  );

  const handleSelectAllShortcut = useCallback(
    (event?: KeyboardEvent) => {
      if (!canRunModifierShortcut(event)) {
        return;
      }
      event?.preventDefault();
      const state = store.getState();
      state.setSelection(
        state.items
          .filter(
            (item) =>
              !item.parentId &&
              !isCanvasItemHidden(item, state.itemsById, state.hiddenParentIds)
          )
          .map((item) => item.id)
      );
    },
    [canRunModifierShortcut, store]
  );

  const handleEscapeShortcut = useCallback(
    (event?: KeyboardEvent) => {
      if (
        isBlockingElement(event?.target ?? null) ||
        isBlockingElement(document.activeElement)
      ) {
        return;
      }
      const state = store.getState();
      if (state.editingId) {
        state.setEditing(null);
        return;
      }
      if (state.composerOpen) {
        state.setComposerOpen(false);
      } else if (state.tool !== "select") {
        state.setTool("select");
      } else {
        state.setSelection([]);
      }
    },
    [store]
  );

  const handleOpenComposerShortcut = useCallback(
    (event?: KeyboardEvent) => {
      if (!canRunCanvasShortcut(event)) {
        return;
      }
      event?.preventDefault();
      openComposer();
    },
    [canRunCanvasShortcut, openComposer]
  );

  const handleToolShortcut = useCallback(
    (nextTool: typeof tool) => (event?: KeyboardEvent) => {
      if (!canRunCanvasShortcut(event)) {
        return;
      }
      store.getState().setTool(nextTool);
    },
    [canRunCanvasShortcut, store]
  );

  const handleDecisionShortcut = useCallback(
    (decision: "picked" | "set_aside") => (event?: KeyboardEvent) => {
      if (!canRunCanvasShortcut(event)) {
        return;
      }
      const state = store.getState();
      const decidable = state.items.filter(
        (item) =>
          state.selectedIds.includes(item.id) &&
          (item.type === "image" || item.type === "linked" || item.type === "svg")
      );
      if (decidable.length > 0) {
        setDecision(
          store,
          decidable.map((item) => item.id),
          decision
        );
      }
    },
    [canRunCanvasShortcut, store]
  );

  const handleGroupShortcut = useCallback(
    (event?: KeyboardEvent) => {
      if (!canRunCanvasShortcut(event)) {
        return;
      }
      if (store.getState().selectedIds.length > 1) {
        groupSelection(store);
      }
    },
    [canRunCanvasShortcut, store]
  );

  const handleFitViewShortcut = useCallback(
    (event?: KeyboardEvent) => {
      if (!canRunCanvasShortcut(event)) {
        return;
      }
      void fitView({ duration: 300, padding: 0.15 });
    },
    [canRunCanvasShortcut, fitView]
  );

  useGlobalCombo("control+z", handleUndoShortcut, canvasComboOptions);
  useGlobalCombo("meta+z", handleUndoShortcut, canvasComboOptions);
  useGlobalCombo("control+shift+z", handleRedoShortcut, canvasComboOptions);
  useGlobalCombo("meta+shift+z", handleRedoShortcut, canvasComboOptions);
  useGlobalCombo("control+y", handleRedoShortcut, canvasComboOptions);
  useGlobalCombo("meta+y", handleRedoShortcut, canvasComboOptions);
  useGlobalCombo("control+j", handleToggleAgentShortcut, canvasComboOptions);
  useGlobalCombo("j+meta", handleToggleAgentShortcut, canvasComboOptions);
  useGlobalCombo("a+control", handleSelectAllShortcut, canvasComboOptions);
  useGlobalCombo("a+meta", handleSelectAllShortcut, canvasComboOptions);
  useGlobalCombo("escape", handleEscapeShortcut, canvasComboOptions);
  useGlobalCombo("enter", handleOpenComposerShortcut, canvasComboOptions);
  useGlobalCombo("/", handleOpenComposerShortcut, canvasComboOptions);
  useGlobalCombo("/+shift", handleOpenComposerShortcut, canvasComboOptions);
  useGlobalCombo("v", handleToolShortcut("select"), canvasComboOptions);
  useGlobalCombo("h", handleToolShortcut("hand"), canvasComboOptions);
  useGlobalCombo("t", handleToolShortcut("text"), canvasComboOptions);
  useGlobalCombo("n", handleToolShortcut("note"), canvasComboOptions);
  useGlobalCombo("p", handleToolShortcut("pen"), canvasComboOptions);
  useGlobalCombo("a", handleToolShortcut("arrow"), canvasComboOptions);
  useGlobalCombo("k", handleDecisionShortcut("picked"), canvasComboOptions);
  useGlobalCombo("x", handleDecisionShortcut("set_aside"), canvasComboOptions);
  useGlobalCombo("g", handleGroupShortcut, canvasComboOptions);
  useGlobalCombo("!+shift", handleFitViewShortcut, canvasComboOptions);
  useGlobalCombo("1+shift", handleFitViewShortcut, canvasComboOptions);

  const sample = async (): Promise<void> => {
    setLoadingSample(true);
    try {
      await loadSampleBoard(store);
      requestAnimationFrame(() => void fitView({ duration: 400, padding: 0.2 }));
    } finally {
      setLoadingSample(false);
    }
  };

  const cursor = tool === "text" || tool === "note" ? "text" : tool === "hand" ? "grab" : "default";
  const flowStyle = useMemo(() => ({ cursor }), [cursor]);
  const onNodeMouseEnter = useCallback(
    (_event: React.MouseEvent, node: CanvasNode) => store.getState().setHoveredId(node.id),
    [store]
  );
  const onNodeMouseLeave = useCallback(
    () => store.getState().setHoveredId(null),
    [store]
  );
  const onMoveStart = useCallback(
    (event: MouseEvent | TouchEvent | null) => {
      // Programmatic moves carry no event; a real one takes the camera back.
      if (event) {
        store.getState().setFollowAgent(false);
      }
    },
    [store]
  );
  const onMoveEnd = useCallback(
    (_event: MouseEvent | TouchEvent | null, next: CanvasDocument["viewport"]) =>
      store.getState().setViewport(next),
    [store]
  );
  const onCloseComposer = useCallback(
    () => store.getState().setComposerOpen(false),
    [store]
  );
  const onAddImages = useCallback(
    (files: File[]) => {
      void addImageFiles(store, files, dropPoint()).catch((error: unknown) => {
        useNotificationStore.getState().addNotification({
          type: "error",
          alert: true,
          dismissable: true,
          content: getErrorMessage(error, "Could not add images to canvas")
        });
      });
    },
    [store, dropPoint]
  );
  const onGenerateImage = useCallback(() => openComposer(), [openComposer]);
  const onPointerMove = useCallback((event: React.PointerEvent) => {
    lastPointer.current = { x: event.clientX, y: event.clientY };
  }, []);
  const onDragOver = useCallback((event: React.DragEvent) => {
    event.preventDefault();
    setDragOver((prev) => (prev ? prev : true));
  }, []);
  const onDragLeave = useCallback((event: React.DragEvent) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setDragOver(false);
    }
  }, []);

  return (
    <Box
      ref={boxRef}
      data-workflow-editor="true"
      sx={{
        ...freshItemSx,
        // A picture takes a pin under the note tool; elsewhere text starts.
        ...(tool === "note" && { "& .react-flow__node": { cursor: "crosshair" } }),
        position: "relative",
        flex: 1,
        minHeight: 0,
        bgcolor: theme.vars.palette.background.default,
        outline: dragOver ? `2px dashed ${theme.vars.palette.primary.main}` : "none",
        outlineOffset: -4
      }}
      onPointerMove={onPointerMove}
      onDoubleClick={onDoubleClick}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <ReactFlow<CanvasNode, CanvasEdge>
        nodes={nodes}
        edges={edges}
        nodeTypes={canvasNodeTypes}
        edgeTypes={canvasEdgeTypes}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onNodeDragStart={onNodeDragStart}
        onNodeDrag={onNodeDrag}
        onNodeDragStop={onNodeDragStop}
        onNodeClick={onNodeClick}
        onNodeDoubleClick={onNodeDoubleClick}
        onNodeMouseEnter={onNodeMouseEnter}
        onNodeMouseLeave={onNodeMouseLeave}
        onPaneClick={onPaneClick}
        onDelete={onDelete}
        onMoveStart={onMoveStart}
        onMoveEnd={onMoveEnd}
        defaultViewport={initialViewport}
        deleteKeyCode={["Backspace", "Delete"]}
        multiSelectionKeyCode="Shift"
        selectionKeyCode={null}
        selectionOnDrag={tool === "select"}
        panOnDrag={tool === "hand" ? true : [1, 2]}
        panOnScroll
        zoomOnScroll={false}
        zoomOnPinch
        zoomOnDoubleClick={false}
        nodesConnectable={false}
        elementsSelectable={tool === "select" || tool === "hand"}
        minZoom={0.1}
        maxZoom={4}
        proOptions={{ hideAttribution: true }}
        colorMode={isDarkMode ? "dark" : "light"}
        style={flowStyle}
      >
        <Background
          variant={BackgroundVariant.Dots}
          gap={24}
          size={1.2}
          color={`rgb(${theme.vars.palette.common.onBackgroundChannel} / 0.12)`}
        />
        <SelectionBar onOpenComposer={openComposer} />
        <CanvasTagLayer />
        <AgentPresenceLayer />
        <PromptComposer prefill={prefill} onClose={onCloseComposer} />
      </ReactFlow>

      <CanvasLinkedStoryboards boardIds={storyboardIds} />
      <CanvasInkLayer />
      <CanvasToolbar
        onAddImages={onAddImages}
        onGenerateImage={onGenerateImage}
      />
      <CanvasBottomComposer />

      {items.length === 0 && (
        <FlexColumn
          sx={{
            position: "absolute",
            inset: 0,
            alignItems: "center",
            justifyContent: "center",
            gap: SPACING.lg,
            pointerEvents: "none"
          }}
        >
          <Text size="big" weight={500}>
            Show NodeTool what you mean
          </Text>
          <Text size="normal" color="secondary">
            Drop or paste images, double-click to write, or press Enter to generate images.
          </Text>
          <FlexRow sx={{ gap: SPACING.md, pointerEvents: "auto" }}>
            <EditorButton onClick={() => void sample()} disabled={loadingSample}>
              {loadingSample ? "Loading…" : "Open the Midnight Laundry sample"}
            </EditorButton>
          </FlexRow>
        </FlexColumn>
      )}
    </Box>
  );
};
