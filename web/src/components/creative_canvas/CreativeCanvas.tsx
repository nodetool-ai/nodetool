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
import { useCreativeCanvas, useCreativeCanvasStoreApi } from "./CreativeCanvasStore";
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
  CanvasItem,
  ImageItem,
  LinkedItem,
  NoteItem,
  StoryboardStripItem,
  TextItem
} from "./types";
import { useIsDarkMode } from "../../hooks/useIsDarkMode";
import { useNotificationStore } from "../../stores/NotificationStore";
import { useStoryboardStore } from "../../stores/storyboard/StoryboardStore";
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
    style: {
      ...(item.type === "ink" ? { pointerEvents: "none" } : undefined),
      ...(dimmed ? { opacity: 0.55 } : undefined),
      ...(freshOrder === undefined ? undefined : freshStyle(freshOrder))
    },
    // Notes and text are edited in place, so a drag must not start on a click
    // inside an active editor; the textarea itself carries `nodrag`.
    draggable: true
  };
};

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

const isEditableTarget = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement &&
  (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));

export const CreativeCanvas = ({ active = true }: { active?: boolean }): React.ReactElement => {
  const theme = useTheme();
  const isDarkMode = useIsDarkMode();
  const store = useCreativeCanvasStoreApi();
  const items = useCreativeCanvas((state) => state.items);
  const relationships = useCreativeCanvas((state) => state.relationships);
  const requests = useCreativeCanvas((state) => state.requests);
  const selectedIds = useCreativeCanvas((state) => state.selectedIds);
  const freshItems = useCreativeCanvas((state) => state.freshItems);
  const dropTargetShotId = useCreativeCanvas((state) => state.dropTargetShotId);
  const tool = useCreativeCanvas((state) => state.tool);
  const viewport = useCreativeCanvas((state) => state.viewport);
  const { screenToFlowPosition, fitView, getViewport, setViewport } = useReactFlow();
  const [selectedEdgeIds, setSelectedEdgeIds] = useState<string[]>([]);
  const [prefill, setPrefill] = useState<{ prompt: string; count: number } | null>(null);
  const [loadingSample, setLoadingSample] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [draggingPictureId, setDraggingPictureId] = useState<string | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const frameDrag = useRef<Map<string, string[]>>(new Map());
  const pictureDragOrigin = useRef<{ id: string; x: number; y: number } | null>(null);
  const lastPointer = useRef<{ x: number; y: number } | null>(null);
  const [initialViewport] = useState(viewport);

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const storyboardIds = useMemo(() => {
    const seen = new Set<string>();
    const ids: string[] = [];
    for (const item of items) {
      if (
        (item.type === "storyboard-strip" || item.type === "take") &&
        !seen.has(item.storyboardId)
      ) {
        seen.add(item.storyboardId);
        ids.push(item.storyboardId);
      }
    }
    return ids;
  }, [items]);
  const nodes = useMemo(() => {
    const ordered = [...items].sort((a, b) => {
      // Parents must precede children for React Flow.
      if (a.parentId === b.id) {
        return 1;
      }
      if (b.parentId === a.id) {
        return -1;
      }
      return Z_ORDER[a.type] - Z_ORDER[b.type];
    });
    return ordered.map((item) =>
      toNode(
        item,
        selectedSet.has(item.id),
        freshItems[item.id],
        draggingPictureId === item.id && dropTargetShotId !== null
      )
    );
  }, [items, selectedSet, freshItems, draggingPictureId, dropTargetShotId]);

  // A step always shows where it came from. A group of results gets one line
  // from each source, to its first result, until one of them is selected.
  const laterResults = useMemo(() => {
    const present = new Set(items.map((item) => item.id));
    const ids = new Set<string>();
    for (const request of requests) {
      const [first, ...rest] = request.slotIds.filter((id) => present.has(id));
      if (first) {
        rest.forEach((id) => ids.add(id));
      }
    }
    return ids;
  }, [items, requests]);
  const edges = useMemo<CanvasEdge[]>(
    () =>
      relationships
        .filter(
          (rel) =>
            rel.type === "annotation" ||
            selectedSet.has(rel.source) ||
            selectedSet.has(rel.target) ||
            !laterResults.has(rel.target)
        )
        .map((rel) => ({
          id: rel.id,
          source: rel.source,
          target: rel.target,
          type: "relationship",
          selected: selectedEdgeIds.includes(rel.id),
          data: {
            kind: rel.type,
            // The role of an input is a detail. It shows with the selection.
            label:
              rel.type === "annotation" ||
              selectedSet.has(rel.source) ||
              selectedSet.has(rel.target)
                ? rel.label
                : undefined
          },
          selectable: rel.type === "annotation",
          markerEnd: {
            type: MarkerType.ArrowClosed,
            width: rel.type === "annotation" ? 16 : 12,
            height: rel.type === "annotation" ? 16 : 12,
            color:
              rel.type === "annotation"
                ? (theme.vars.palette.error.main as string)
                : (theme.vars.palette.text.secondary as string)
          },
          zIndex: Z_INDEX.dropdown
        })),
    [relationships, selectedSet, selectedEdgeIds, laterResults, theme]
  );

  const onNodesChange = useCallback(
    (changes: NodeChange<CanvasNode>[]) => {
      const state = store.getState();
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
          const item = state.items.find((candidate) => candidate.id === change.id);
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
              const child = state.items.find((candidate) => candidate.id === id);
              if (child && !positions[id]) {
                positions[id] = { x: child.x + dx, y: child.y + dy };
              }
            }
          }
        } else if (change.type === "dimensions" && change.dimensions) {
          const item = state.items.find((candidate) => candidate.id === change.id);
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
      for (const n of dragged) {
        const item = state.items.find((candidate) => candidate.id === n.id);
        if (item?.type !== "frame") {
          continue;
        }
        const inside = state.items
          .filter(
            (candidate) =>
              candidate.id !== item.id &&
              !candidate.parentId &&
              !draggedIds.has(candidate.id) &&
              contains(item, absoluteRect(candidate, state.items)) &&
              (candidate.type !== "frame" ||
                candidate.width * candidate.height < item.width * item.height)
          )
          .map((candidate) => candidate.id);
        frameDrag.current.set(item.id, inside);
      }

      if (dragged.length === 1) {
        const single = state.items.find((candidate) => candidate.id === node.id);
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
      const draggedItem = state.items.find((candidate) => candidate.id === node.id);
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

      const draggedItem = state.items.find((candidate) => candidate.id === node.id);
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
      const strip = state.items.find(
        (candidate): candidate is StoryboardStripItem =>
          candidate.id === draggedItem.stripId && candidate.type === "storyboard-strip"
      );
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
        state.syncStoryboardShots(strip.id, layout.shots, {
          width: layout.width,
          height: layout.height
        });
      }
    },
    [store, dragFlowPoint]
  );

  const onDelete = useCallback(
    ({ nodes: deletedNodes, edges: deletedEdges }: { nodes: CanvasNode[]; edges: CanvasEdge[] }) => {
      const state = store.getState();
      if (deletedNodes.length > 0) {
        for (const deletedNode of deletedNodes) {
          if (deletedNode.data.item.type === "slot") {
            cancelSlotGeneration(deletedNode.id);
          }
        }
        state.removeItems(deletedNodes.map((node) => node.id));
      }
      if (deletedEdges.length > 0) {
        state.removeRelationships(deletedEdges.map((edge) => edge.id));
      }
    },
    [store]
  );

  // Abort any in-flight direct image generations when this canvas unmounts.
  useEffect(
    () => () => {
      const slotIds = store
        .getState()
        .items.filter((item) => item.type === "slot")
        .map((item) => item.id);
      cancelCanvasGenerations(slotIds);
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
      const files = Array.from(event.clipboardData.files).filter((file) => file.type.startsWith("image/"));
      if (files.length > 0) {
        event.preventDefault();
        void addImageFiles(store, files, dropPoint());
        return;
      }
      const text = event.clipboardData.getData("text/plain");
      if (text) {
        event.preventDefault();
        const at = dropPoint();
        const item: TextItem = { id: newId(), type: "text", x: at.x, y: at.y, width: 320, height: 32, content: text, createdBy: "user" };
        store.getState().addItems([item]);
        store.getState().setSelection([item.id]);
      }
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [active, store, dropPoint]);

  // Keyboard: tools, undo, decisions, composer.
  useEffect(() => {
    if (!active) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (isEditableTarget(event.target)) {
        return;
      }
      const state = store.getState();
      // A note that just opened may not have the keyboard yet; its first
      // letters must not switch tools.
      if (state.editingId) {
        if (event.key === "Escape") {
          state.setEditing(null);
        }
        return;
      }
      const mod = event.metaKey || event.ctrlKey;
      const key = event.key.toLowerCase();
      if (mod && key === "z") {
        event.preventDefault();
        if (event.shiftKey) {
          state.redo();
        } else {
          state.undo();
        }
        return;
      }
      if (mod && key === "y") {
        event.preventDefault();
        state.redo();
        return;
      }
      if (mod && key === "j") {
        event.preventDefault();
        state.setAgentOpen(!state.agentOpen);
        return;
      }
      if (mod && key === "a") {
        event.preventDefault();
        state.setSelection(state.items.filter((item) => !item.parentId).map((item) => item.id));
        return;
      }
      if (mod) {
        return;
      }
      if (event.key === "Escape") {
        if (state.composerOpen) {
          state.setComposerOpen(false);
        } else if (state.tool !== "select") {
          state.setTool("select");
        } else {
          state.setSelection([]);
        }
        return;
      }
      if (event.key === "Enter" || event.key === "/") {
        event.preventDefault();
        openComposer();
        return;
      }
      const tools: Record<string, typeof state.tool> = {
        v: "select",
        h: "hand",
        t: "text",
        n: "note",
        p: "pen",
        a: "arrow"
      };
      if (tools[key]) {
        state.setTool(tools[key]);
        return;
      }
      const decidable = state.items.filter(
        (item) =>
          state.selectedIds.includes(item.id) &&
          (item.type === "image" || item.type === "linked" || item.type === "svg")
      );
      if (key === "k" && decidable.length > 0) {
        setDecision(store, decidable.map((item) => item.id), "picked");
      } else if (key === "x" && decidable.length > 0) {
        setDecision(store, decidable.map((item) => item.id), "set_aside");
      } else if (key === "g" && state.selectedIds.length > 1) {
        groupSelection(store);
      } else if (key === "1" && event.shiftKey) {
        void fitView({ duration: 300, padding: 0.15 });
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [active, store, openComposer, fitView]);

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

  return (
    <Box
      ref={boxRef}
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
      onPointerMove={(event: React.PointerEvent) => {
        lastPointer.current = { x: event.clientX, y: event.clientY };
      }}
      onDoubleClick={onDoubleClick}
      onDragOver={(event: React.DragEvent) => {
        event.preventDefault();
        if (!dragOver) {
          setDragOver(true);
        }
      }}
      onDragLeave={(event: React.DragEvent) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setDragOver(false);
        }
      }}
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
        onNodeMouseEnter={(_event, node) => setHoveredId(node.id)}
        onNodeMouseLeave={() => setHoveredId(null)}
        onPaneClick={onPaneClick}
        onDelete={onDelete}
        onMoveStart={(event) => {
          // Programmatic moves carry no event; a real one takes the camera back.
          if (event) {
            store.getState().setFollowAgent(false);
          }
        }}
        onMoveEnd={(_event, next) => store.getState().setViewport(next)}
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
        style={{ cursor }}
      >
        <Background
          variant={BackgroundVariant.Dots}
          gap={24}
          size={1.2}
          color={`rgb(${theme.vars.palette.common.onBackgroundChannel} / 0.12)`}
        />
        <SelectionBar onOpenComposer={openComposer} />
        <CanvasTagLayer hoveredId={hoveredId} />
        <AgentPresenceLayer />
        <PromptComposer prefill={prefill} onClose={() => store.getState().setComposerOpen(false)} />
      </ReactFlow>

      <CanvasLinkedStoryboards boardIds={storyboardIds} />
      <CanvasInkLayer />
      <CanvasToolbar
        onAddImages={(files) => void addImageFiles(store, files, dropPoint())}
        onGenerateImage={() => openComposer()}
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
