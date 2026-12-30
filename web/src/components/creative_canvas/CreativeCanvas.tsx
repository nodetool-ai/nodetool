/**
 * Creative canvas: a free board for media, text and ink where the person and
 * the generator work side by side, powered by `@nodetool-ai/canvas-stage`.
 * Layout changes never start generation; only an action with a stated output
 * count does.
 */

import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  hitTestCanvas,
  planCanvasArrow,
  planCanvasStroke
} from "@nodetool-ai/canvas-core";
import {
  CanvasStage,
  useStageKeyboard,
  type ArrowCommit,
  type Camera,
  type CameraChangeMeta,
  type CommitResult,
  type DragUpdate,
  type ItemResize,
  type MoveCommit,
  type PointerIntent,
  type StageHandle,
  type StageInteractionOptions,
  type StageItem,
  type StageLabels,
  type StagePort,
  type StageSlotContext,
  type StageToolHandler,
  type StageToolId,
  type StrokeCommit
} from "@nodetool-ai/canvas-stage";
import "./creativeCanvasStage.css";
import { useTheme } from "@mui/material/styles";

import { AgentPresenceOverlay, AgentPresenceScreenChip } from "./AgentPresenceLayer";
import { withAgentPresence } from "./agentPresence";
import { createCanvasAgentHandler, setCanvasAgentHandler } from "./canvasAgentBridge";
import {
  isCanvasItemHidden,
  useCreativeCanvas,
  useCreativeCanvasStoreApi
} from "./CreativeCanvasStore";
import { CanvasEdgesLayer } from "./CanvasEdges";
import {
  INK_WIDTH,
  createCreativeCanvasSpecs
} from "./CanvasNodes";
import {
  CanvasBottomComposer,
  PromptComposer,
  SelectionBar
} from "./CanvasSelectionUi";
import { CanvasStageHandleContext } from "./CanvasStageContext";
import { CanvasTagLayer } from "./CanvasTagLayer";
import { CanvasToolbar } from "./CanvasToolbar";
import { Z_ORDER } from "./canvasCapture";
import { openLinkedItemInTab } from "./LinkedNodeView";
import {
  SCENE_LANE_PADDING_X,
  SHOT_PITCH,
  STRIP_BODY_PADDING,
  computeStripLayout,
  persistStoryboard
} from "./StoryboardStripNode";
import { isInlineEditableLinked } from "./linkedEdits";
import { addImageFiles, groupSelection, loadSampleBoard, pinNoteAt, setDecision } from "./commands";
import { dropNodeToolPayload } from "./dropHandler";
import { cancelCanvasGenerations } from "./generation";
import { absoluteRect, boundsOf, newId, shotAtPoint } from "./layout";
import { placeInShot, type ShotStillSource } from "./placeInShot";
import { strokeOnTake } from "./takes";
import type {
  CanvasItem,
  CanvasTool,
  ImageItem,
  LinkedItem,
  NoteItem,
  StoryboardStripItem,
  TextItem
} from "./types";
import { useIsDarkMode } from "../../hooks/useIsDarkMode";
import { useGlobalCombo } from "../../stores/KeyPressedStore";
import { useNotificationStore } from "../../stores/NotificationStore";
import { useStoryboardStore } from "../../editor_host/storyboard/StoryboardStore";
import { useStoryboardGenerationSubscriptions } from "../../editor_host/storyboard/StoryboardGenerationStore";
import { useStoryboardServerSync } from "../../editor_host/storyboard/useStoryboardServerSync";
import {
  hasStoryboardSaver,
  subscribeStoryboardSavers
} from "../../editor_host/storyboard/storyboardSaveRegistry";
import { isEditableElement } from "../../utils/browser";
import { getErrorMessage } from "../../utils/errorHandling";
import {
  Box,
  FlexColumn,
  FlexRow,
  MOTION,
  SPACING,
  Text,
  reducedMotion
} from "../ui_primitives";
import { EditorButton } from "../editor_ui";

/** Items a note can be pinned to. On a group or a strip it is a loose note. */
const PINNABLE = new Set<CanvasItem["type"]>([
  "image",
  "svg",
  "linked",
  "storyboard-shot",
  "slot"
]);

const STAGE_LABELS: StageLabels = {
  viewport: "Creative canvas",
  viewportDescription: "Free board for media, notes, ink, and storyboards",
  selected: "Selected",
  resize: "Resize",
  loadImageError: "Image unavailable",
  retry: "Retry",
  itemKinds: {
    image: "Image",
    svg: "SVG",
    text: "Text",
    note: "Note",
    frame: "Group",
    ink: "Ink stroke",
    slot: "Generation slot",
    linked: "Linked item",
    "storyboard-strip": "Storyboard strip",
    "storyboard-shot": "Storyboard shot",
    take: "Video take"
  }
};

const STAGE_INTERACTION: StageInteractionOptions = {
  emptyDrag: "marquee",
  touchEmptyDrag: "pan",
  panButtons: [1, 2],
  spacePan: true
};

const STAGE_LIMITS = {
  minZoom: 0.1,
  maxZoom: 4,
  interactiveMinZoom: 0.1
} as const;

const toStageTool = (tool: CanvasTool): StageToolId => {
  switch (tool) {
    case "hand":
      return "pan";
    case "pen":
      return "ink";
    default:
      return tool;
  }
};

const fromStageTool = (tool: StageToolId): CanvasTool => {
  switch (tool) {
    case "pan":
      return "hand";
    case "ink":
      return "pen";
    case "select":
      return "select";
    case "text":
      return "text";
    case "note":
      return "note";
    case "arrow":
      return "arrow";
    default:
      return "select";
  }
};

/** Entrance animation for agent-placed items and strokes. */
const freshItemSx = {
  "@keyframes canvas-item-in": {
    from: { opacity: 0, transform: "scale(0.94) translateY(8px)" },
    to: { opacity: 1, transform: "none" }
  },
  "@keyframes canvas-ink-in": {
    from: { strokeDashoffset: 1 },
    to: { strokeDashoffset: 0 }
  },
  "& .nt-stage-tile:not([data-kind='ink']) .agent-fresh > *": {
    animation: `canvas-item-in ${MOTION.slow} both`,
    animationDelay: "var(--fresh-delay)",
    ...reducedMotion({ animation: "none" })
  },
  "& .nt-stage-tile[data-kind='ink'] .agent-fresh path.nt-stage-stroke-path": {
    strokeDasharray: 1,
    animation: `canvas-ink-in ${MOTION.slow} both`,
    animationDelay: "var(--fresh-delay)",
    ...reducedMotion({ animation: "none", strokeDasharray: "none" })
  }
} as const;

const toStageItem = (item: CanvasItem): StageItem<CanvasItem> => ({
  id: item.id,
  type: item.type,
  x: item.x,
  y: item.y,
  width: item.width,
  height: item.height,
  z: Z_ORDER[item.type],
  data: item,
  ...(item.parentId !== undefined ? { parentId: item.parentId } : undefined),
  ...(item.locked !== undefined ? { locked: item.locked } : undefined)
});

const isDroppablePicture = (item: CanvasItem | undefined): item is ImageItem | LinkedItem =>
  Boolean(
    item &&
      (item.type === "image" ||
        (item.type === "linked" &&
          item.kind === "asset" &&
          Boolean(item.contentType?.startsWith("image/"))))
  );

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
  if (node.hasAttribute("data-stage-item-id")) {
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

const CanvasBoardWriter = ({ boardId }: { boardId: string }): null => {
  useStoryboardServerSync(boardId);
  // Renders that were running before a reload land on the canvas too.
  useStoryboardGenerationSubscriptions(boardId);
  return null;
};

const CanvasBoardSyncSession = ({
  boardId
}: {
  boardId: string;
}): React.ReactElement | null => {
  // Only take sync ownership once the board is known to exist on the server,
  // so a deleted board is never recreated empty.
  const hasServerRevision = useStoryboardStore((state) =>
    Boolean(state.serverRevisions[boardId])
  );
  const [writer, setWriter] = useState(() => !hasStoryboardSaver(boardId));

  useEffect(() => {
    if (writer) {
      return;
    }
    const takeOverWhenFree = (): void => {
      if (!hasStoryboardSaver(boardId)) {
        setWriter(true);
      }
    };
    takeOverWhenFree();
    return subscribeStoryboardSavers(takeOverWhenFree);
  }, [writer, boardId]);

  return writer && hasServerRevision ? <CanvasBoardWriter boardId={boardId} /> : null;
};

/**
 * Reconciles a storyboard strip's child `StoryboardShotItem` nodes and bounds
 * outside the item layer so strip sync keeps running even when the strip tile
 * itself is culled or unmounted.
 */
const CanvasStripShotSync = memo(({ stripId }: { stripId: string }): null => {
  const canvasStore = useCreativeCanvasStoreApi();
  const storyboardId = useCreativeCanvas((state) => {
    const item = state.itemsById[stripId];
    return item?.type === "storyboard-strip" ? item.storyboardId : undefined;
  });
  const sceneId = useCreativeCanvas((state) => {
    const item = state.itemsById[stripId];
    return item?.type === "storyboard-strip" ? item.sceneId : undefined;
  });
  const collapsedSceneIds = useCreativeCanvas((state) => {
    const item = state.itemsById[stripId];
    return item?.type === "storyboard-strip" ? item.collapsedSceneIds : undefined;
  });
  const createdBy = useCreativeCanvas((state) => {
    const item = state.itemsById[stripId];
    return item?.type === "storyboard-strip" ? item.createdBy : undefined;
  });
  const board = useStoryboardStore((state) =>
    storyboardId ? state.boards[storyboardId] : undefined
  );

  useEffect(() => {
    if (!storyboardId || !board) {
      return;
    }
    const current = canvasStore.getState().itemsById[stripId];
    if (!current || current.type !== "storyboard-strip") {
      return;
    }
    const layout = computeStripLayout(
      {
        ...current,
        storyboardId,
        sceneId,
        collapsedSceneIds,
        createdBy: createdBy ?? current.createdBy
      },
      board
    );
    canvasStore.getState().syncStoryboardShots(
      stripId,
      layout.shots,
      {
        width: layout.width,
        height: layout.height
      },
      layout.hiddenShotIds
    );
  }, [board, canvasStore, collapsedSceneIds, createdBy, sceneId, storyboardId, stripId]);

  return null;
});
CanvasStripShotSync.displayName = "CanvasStripShotSync";

/**
 * Keeps every storyboard behind a strip or a take on this canvas synced
 * with server updates (such as agent edits) when no storyboard tab already
 * owns that board's saver, and reconciles strip child shots outside the item
 * layer.
 */
export const CanvasLinkedStoryboards = memo(
  ({
    boardIds,
    stripIds = []
  }: {
    boardIds: readonly string[];
    stripIds?: readonly string[];
  }): React.ReactElement => (
    <>
      {boardIds.map((boardId) => (
        <CanvasBoardSyncSession key={boardId} boardId={boardId} />
      ))}
      {stripIds.map((stripId) => (
        <CanvasStripShotSync key={stripId} stripId={stripId} />
      ))}
    </>
  )
);
CanvasLinkedStoryboards.displayName = "CanvasLinkedStoryboards";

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
  const editingId = useCreativeCanvas((state) => state.editingId);
  const dropTargetShotId = useCreativeCanvas((state) => state.dropTargetShotId);
  const tool = useCreativeCanvas((state) => state.tool);

  const stageRef = useRef<StageHandle | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const lastPointer = useRef<{ x: number; y: number } | null>(null);
  const stageItemCacheRef = useRef<Map<string, { item: CanvasItem; stageItem: StageItem<CanvasItem> }>>(
    new Map()
  );
  const storyboardIdsRef = useRef<string[]>([]);
  const storyboardStripIdsRef = useRef<string[]>([]);

  const [camera, setCamera] = useState<Camera>(() => store.getState().viewport);
  const [selectedEdgeIds, setSelectedEdgeIds] = useState<string[]>([]);
  const [prefill, setPrefill] = useState<{ prompt: string; count: number } | null>(null);
  const [loadingSample, setLoadingSample] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [draggingPictureId, setDraggingPictureId] = useState<string | null>(null);

  const dimmedPictureId = dropTargetShotId !== null ? draggingPictureId : null;
  const specs = useMemo(() => createCreativeCanvasSpecs(), []);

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

  const storyboardStripIds = useMemo(() => {
    void structureVersion;
    const ids: string[] = [];
    for (const item of store.getState().items) {
      if (item.type === "storyboard-strip") {
        ids.push(item.id);
      }
    }
    const prev = storyboardStripIdsRef.current;
    if (prev.length === ids.length && prev.every((id, index) => id === ids[index])) {
      return prev;
    }
    storyboardStripIdsRef.current = ids;
    return ids;
  }, [structureVersion, store]);

  const stageItems = useMemo<StageItem<CanvasItem>[]>(() => {
    const prevCache = stageItemCacheRef.current;
    const nextCache = new Map<string, { item: CanvasItem; stageItem: StageItem<CanvasItem> }>();
    const result: StageItem<CanvasItem>[] = [];
    for (const item of items) {
      if (isCanvasItemHidden(item, itemsById, hiddenParentIds)) {
        continue;
      }
      const cached = prevCache.get(item.id);
      if (cached && cached.item === item) {
        nextCache.set(item.id, cached);
        result.push(cached.stageItem);
        continue;
      }
      const stageItem = toStageItem(item);
      nextCache.set(item.id, { item, stageItem });
      result.push(stageItem);
    }
    stageItemCacheRef.current = nextCache;
    return result;
  }, [items, itemsById, hiddenParentIds]);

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

  const screenToCanvas = useCallback(
    (clientPoint: { x: number; y: number }): { x: number; y: number } => {
      const handle = stageRef.current;
      if (handle) {
        return handle.screenToCanvas(clientPoint);
      }
      const vp = store.getState().viewport;
      const box = boxRef.current?.getBoundingClientRect();
      const left = box?.left ?? 0;
      const top = box?.top ?? 0;
      return {
        x: (clientPoint.x - left - vp.x) / vp.zoom,
        y: (clientPoint.y - top - vp.y) / vp.zoom
      };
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
      if (!state.runCommand({ type: "place", item })) {
        return;
      }
      state.setSelection([item.id]);
      state.setEditing(item.id);
      state.setTool("select");
    },
    [store]
  );

  const openComposer = useCallback(
    (next?: { prompt: string; count: number }) => {
      setPrefill(next ?? null);
      const state = store.getState();
      state.setComposerOpen(true);
      const bounds = boundsOf(
        state.items
          .filter((item) => state.selectedIds.includes(item.id))
          .map((item) => absoluteRect(item, state.items))
      );
      if (!bounds) {
        return;
      }
      const handle = stageRef.current;
      const vp = handle ? handle.getCamera() : state.viewport;
      const size = handle ? handle.getSize() : state.frame;
      const viewW = size.width > 0 ? size.width : window.innerWidth;
      const viewH = size.height > 0 ? size.height : window.innerHeight;
      const bottom = (bounds.y + bounds.height) * vp.zoom + vp.y;
      const limit = viewH * 0.5;
      const right = (bounds.x + bounds.width / 2) * vp.zoom + vp.x;
      const dx = right > viewW - 260 ? viewW - 260 - right : 0;
      if (bottom > limit || dx !== 0) {
        handle?.setCamera(
          { x: vp.x + dx, y: vp.y - Math.max(0, bottom - limit), zoom: vp.zoom },
          { duration: 250 }
        );
      }
    },
    [store]
  );

  const onCameraChange = useCallback(
    (next: Camera, meta: CameraChangeMeta) => {
      setCamera(next);
      if (meta.source === "user" && meta.phase === "start") {
        store.getState().setFollowAgent(false);
      }
      if (meta.phase === "end") {
        store.getState().setViewport(next);
      }
    },
    [store]
  );

  const onSelectionChange = useCallback(
    (ids: string[]) => {
      const state = store.getState();
      const idSet = new Set(ids);
      state.setSelection(state.items.filter((item) => idSet.has(item.id)).map((item) => item.id));
      if (ids.length > 0) {
        setSelectedEdgeIds([]);
      }
    },
    [store]
  );

  const onToolChange = useCallback(
    (next: StageToolId) => {
      store.getState().setTool(fromStageTool(next));
    },
    [store]
  );

  const onDragUpdate = useCallback(
    (update: DragUpdate) => {
      const state = store.getState();
      if (update.phase === "end" || update.phase === "cancel") {
        setDraggingPictureId(null);
        if (state.dropTargetShotId !== null) {
          state.setDropTargetShotId(null);
        }
        return;
      }
      if (update.ids.length === 1) {
        const single = state.itemsById[update.ids[0]];
        if (isDroppablePicture(single)) {
          setDraggingPictureId(single.id);
          const hit = shotAtPoint(state.items, update.pointer);
          state.setDropTargetShotId(hit?.id ?? null);
          return;
        }
      }
      setDraggingPictureId(null);
      if (state.dropTargetShotId !== null) {
        state.setDropTargetShotId(null);
      }
    },
    [store]
  );

  const onCommitMove = useCallback(
    (commit: MoveCommit): CommitResult => {
      setDraggingPictureId(null);
      const state = store.getState();
      state.setDropTargetShotId(null);

      if (commit.source === "pointer" && commit.moves.length === 1) {
        const move = commit.moves[0];
        const draggedItem = state.itemsById[move.base.id];
        if (isDroppablePicture(draggedItem)) {
          const point = commit.pointer ?? {
            x: move.x + move.base.width / 2,
            y: move.y + move.base.height / 2
          };
          const targetShot = shotAtPoint(state.items, point);
          if (targetShot) {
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
            return "consumed";
          }
        }

        if (draggedItem?.type === "storyboard-shot") {
          const stripCandidate = state.itemsById[draggedItem.stripId];
          const strip: StoryboardStripItem | undefined =
            stripCandidate?.type === "storyboard-strip" ? stripCandidate : undefined;
          const board = strip
            ? useStoryboardStore.getState().boards[draggedItem.storyboardId]
            : undefined;
          if (!strip || !board) {
            return "consumed";
          }
          const layout = computeStripLayout(strip, board);
          const expandedScenes = layout.scenes.filter((scene) => !scene.collapsed);
          if (expandedScenes.length === 0) {
            return "consumed";
          }
          const cx = move.x + move.base.width / 2;
          const cy = move.y + move.base.height / 2;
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
          }
          // Returning "consumed" snaps unchanged shots back immediately and
          // lets CanvasStripShotSync place reordered shots in their new slots.
          return "consumed";
        }
      }

      const positions: Record<string, { x: number; y: number }> = {};
      let skippedShot = false;
      for (const move of commit.moves) {
        const item = state.itemsById[move.base.id];
        if (item?.type === "storyboard-shot" || move.base.type === "storyboard-shot") {
          skippedShot = true;
          continue;
        }
        positions[move.base.id] = { x: move.x, y: move.y };
      }
      if (Object.keys(positions).length === 0) {
        return skippedShot ? "consumed" : "applied";
      }
      state.checkpoint();
      state.setPositions(positions);
      return "applied";
    },
    [store]
  );

  const onCommitResize = useCallback(
    (resize: ItemResize): CommitResult => {
      const state = store.getState();
      const current = state.itemsById[resize.base.id];
      if (!current) {
        return "rejected";
      }
      const baseRect = {
        x: resize.base.x,
        y: resize.base.y,
        width: resize.base.width,
        height: resize.base.height
      };
      const nextRect = {
        x: resize.x,
        y: resize.y,
        width: resize.width,
        height: resize.height
      };
      const result = state.setItemGeometry(resize.base.id, nextRect, {
        checkpoint: true,
        baseRect
      });
      // Reject when a concurrent edit made rebasing invalid (non-positive extent);
      // genuine no-op commits still return "applied" so the stage settles cleanly.
      const isNoOp =
        Math.abs(nextRect.x - baseRect.x) <= 1e-6 &&
        Math.abs(nextRect.y - baseRect.y) <= 1e-6 &&
        Math.abs(nextRect.width - baseRect.width) <= 1e-6 &&
        Math.abs(nextRect.height - baseRect.height) <= 1e-6;
      return result || isNoOp ? "applied" : "rejected";
    },
    [store]
  );

  const onCommitStroke = useCallback(
    (stroke: StrokeCommit): CommitResult => {
      const state = store.getState();
      const visible = state.items.filter(
        (item) => !isCanvasItemHidden(item, state.itemsById, state.hiddenParentIds)
      );
      const planned = planCanvasStroke(visible, newId(), [...stroke.points]);
      if (!planned) {
        return "rejected";
      }
      if ("take" in planned) {
        const { take } = planned;
        const noteId = strokeOnTake(
          take,
          stroke.points.map(([x, y]): [number, number] => {
            const screenPt = stroke.canvasToScreen({ x, y });
            return [screenPt.x, screenPt.y];
          }),
          boxRef.current
        );
        if (noteId) {
          void persistStoryboard(take.storyboardId);
          state.setTool("select");
          if (stroke.pointerType !== "touch") {
            state.setEditing(noteId);
          }
        }
        return "applied";
      }
      const { ink } = planned;
      state.addItems([ink]);
      if (stroke.pointerType !== "touch") {
        state.setEditing(ink.id);
      }
      return "applied";
    },
    [store]
  );

  const onCommitArrow = useCallback(
    (arrow: ArrowCommit): CommitResult => {
      if (!arrow.sourceItem) {
        return "rejected";
      }
      const state = store.getState();
      const visible = state.items.filter(
        (item) => !isCanvasItemHidden(item, state.itemsById, state.hiddenParentIds)
      );
      const planned = planCanvasArrow(visible, {
        type: "arrow",
        id: newId(),
        noteId: newId(),
        sourceId: arrow.sourceItem.id,
        start: arrow.start,
        end: arrow.end
      });
      if (!planned) {
        return "rejected";
      }
      if (planned.note) {
        state.addItems([planned.note], [planned.relationship]);
        state.setTool("select");
        state.setSelection([planned.note.id]);
        state.setEditing(planned.note.id);
      } else {
        state.addRelationship(planned.relationship);
      }
      return "applied";
    },
    [store]
  );

  const onMeasure = useCallback(
    (id: string, height: number) => {
      if (Number.isFinite(height) && height > 0) {
        store.getState().setMeasuredHeight(id, height);
      }
    },
    [store]
  );

  const onPointerIntent = useCallback(
    (intent: PointerIntent) => {
      const state = store.getState();
      if (intent.kind === "hoverEnter") {
        state.setHoveredId(intent.itemId);
        return;
      }
      if (intent.kind === "hoverLeave") {
        if (state.hoveredId === intent.itemId) {
          state.setHoveredId(null);
        }
        return;
      }
      if (intent.kind === "click") {
        setSelectedEdgeIds([]);
        if (intent.itemId === null) {
          state.setComposerOpen(false);
        }
        return;
      }
      if (intent.kind === "doubleClick") {
        if (intent.itemId === null) {
          createTextAt("text", intent.at);
          return;
        }
        const item = state.itemsById[intent.itemId];
        if (!item) {
          return;
        }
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
      }
    },
    [store, createTextAt, openComposer]
  );

  const handleDropData = useCallback(
    (dt: DataTransfer, position: { x: number; y: number }) => {
      setDragOver(false);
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
    [store]
  );

  const pickTarget = useCallback(
    (
      target: { readonly point: { readonly x: number; readonly y: number } },
      toolKind: "ink" | "arrow",
      currentStageItems: readonly StageItem[],
      absRects: ReadonlyMap<string, { x: number; y: number; width: number; height: number }>
    ): StageItem | undefined => {
      const boxes = currentStageItems.map((it) => it.data as CanvasItem);
      const hit = hitTestCanvas(
        boxes,
        target.point,
        toolKind,
        absRects
      );
      return hit ? currentStageItems.find((it) => it.id === hit.id) : undefined;
    },
    []
  );

  const customTools = useMemo<ReadonlyMap<string, StageToolHandler>>(
    () =>
      new Map<string, StageToolHandler>([
        [
          "text",
          {
            id: "text",
            cursor: "text",
            onPointerDown: (event, ctx) => {
              if (event.button !== 0) {
                return;
              }
              const at = ctx.screenToCanvas({ x: event.clientX, y: event.clientY });
              createTextAt("text", at);
            }
          }
        ],
        [
          "note",
          {
            id: "note",
            cursor: "crosshair",
            onPointerDown: (event, ctx) => {
              if (event.button !== 0) {
                return;
              }
              const at = ctx.screenToCanvas({ x: event.clientX, y: event.clientY });
              const hit = ctx.hitTestItem(event.target, at);
              const item = hit ? store.getState().itemsById[hit.id] : undefined;
              // A take writes notes on its own picture.
              if (item?.type === "take") {
                return;
              }
              if (item && PINNABLE.has(item.type)) {
                pinNoteAt(store, item.id, at);
              } else {
                createTextAt("note", at);
              }
            }
          }
        ]
      ]),
    [createTextAt, store]
  );

  const strokeStyle = useMemo(
    () => ({
      color: theme.vars.palette.error.main,
      colorToken: "red",
      width: INK_WIDTH
    }),
    [theme.vars.palette.error.main]
  );

  const port = useMemo<StagePort>(
    () => ({
      items: stageItems,
      camera,
      selectedIds,
      editingId,
      tool: toStageTool(tool),
      editable: true,
      limits: STAGE_LIMITS,
      strokeStyle,
      labels: STAGE_LABELS,
      onCameraChange,
      onSelectionChange,
      onToolChange,
      onDragUpdate,
      onCommitMove,
      onCommitResize,
      onCommitStroke,
      onCommitArrow,
      onMeasure,
      onPointerIntent,
      onDrop: (dataTransfer, at) => handleDropData(dataTransfer, at),
      pickTarget
    }),
    [
      stageItems,
      camera,
      selectedIds,
      editingId,
      tool,
      strokeStyle,
      onCameraChange,
      onSelectionChange,
      onToolChange,
      onDragUpdate,
      onCommitMove,
      onCommitResize,
      onCommitStroke,
      onCommitArrow,
      onMeasure,
      onPointerIntent,
      handleDropData,
      pickTarget
    ]
  );

  const keyboard = useStageKeyboard({
    port,
    stage: stageRef,
    bindings: {
      focusNavigation: true,
      toggleSelection: true,
      nudgeAndResize: true
    }
  });

  useEffect(() => () => cancelCanvasGenerations(store), [store]);

  const dropPoint = useCallback((): { x: number; y: number } => {
    if (lastPointer.current) {
      return screenToCanvas(lastPointer.current);
    }
    const handle = stageRef.current;
    const vp = handle ? handle.getCamera() : store.getState().viewport;
    const size = handle ? handle.getSize() : store.getState().frame;
    const w = size.width > 0 ? size.width : window.innerWidth;
    const h = size.height > 0 ? size.height : window.innerHeight;
    return { x: (-vp.x + w / 2) / vp.zoom - 180, y: (-vp.y + h / 2) / vp.zoom - 120 };
  }, [screenToCanvas, store]);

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
      withAgentPresence(
        store,
        createCanvasAgentHandler(store, {
          fitToItems: (ids) =>
            stageRef.current?.fitView({ ids, duration: 400, padding: 0.3 }),
          viewportCenter: () => {
            const handle = stageRef.current;
            const vp = handle ? handle.getCamera() : store.getState().viewport;
            const size = handle ? handle.getSize() : store.getState().frame;
            const w = size.width > 0 ? size.width : window.innerWidth;
            const h = size.height > 0 ? size.height : window.innerHeight;
            return { x: (-vp.x + w / 2) / vp.zoom, y: (-vp.y + h / 2) / vp.zoom };
          }
        })
      )
    );
    return () => setCanvasAgentHandler(id, null);
  }, [store]);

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
      if (
        isBlockingElement(event?.target ?? null) ||
        isBlockingElement(document.activeElement)
      ) {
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

  const handleDeleteShortcut = useCallback(
    (event?: KeyboardEvent) => {
      if (!canRunModifierShortcut(event)) {
        return;
      }
      const state = store.getState();
      const deletableItemIds = state.selectedIds.filter((id) => {
        const item = state.itemsById[id];
        return item !== undefined && item.type !== "storyboard-shot";
      });
      const relationshipIds = selectedEdgeIds;
      if (deletableItemIds.length === 0 && relationshipIds.length === 0) {
        return;
      }
      event?.preventDefault();
      for (const id of deletableItemIds) {
        if (state.itemsById[id]?.type === "slot") {
          state.slotJobs.cancel(id);
        }
      }
      state.removeItemsAndRelationships(deletableItemIds, relationshipIds);
      if (relationshipIds.length > 0) {
        setSelectedEdgeIds([]);
      }
    },
    [canRunModifierShortcut, selectedEdgeIds, store]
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
      setSelectedEdgeIds([]);
    },
    [canRunModifierShortcut, store]
  );

  const handleEscapeShortcut = useCallback(
    (event?: KeyboardEvent) => {
      if (event?.defaultPrevented) {
        return;
      }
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
        setSelectedEdgeIds([]);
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
      const focusedTile =
        document.activeElement instanceof HTMLElement &&
        document.activeElement.hasAttribute("data-stage-item-id")
          ? document.activeElement.dataset.stageItemId
          : undefined;
      if (focusedTile) {
        const state = store.getState();
        if (state.itemsById[focusedTile] && !state.selectedIds.includes(focusedTile)) {
          state.setSelection([focusedTile]);
        }
      }
      openComposer();
    },
    [canRunCanvasShortcut, openComposer, store]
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
      stageRef.current?.fitView({ duration: 300, padding: 0.15 });
    },
    [canRunCanvasShortcut]
  );

  useGlobalCombo("control+z", handleUndoShortcut, canvasComboOptions);
  useGlobalCombo("meta+z", handleUndoShortcut, canvasComboOptions);
  useGlobalCombo("control+shift+z", handleRedoShortcut, canvasComboOptions);
  useGlobalCombo("meta+shift+z", handleRedoShortcut, canvasComboOptions);
  useGlobalCombo("control+y", handleRedoShortcut, canvasComboOptions);
  useGlobalCombo("meta+y", handleRedoShortcut, canvasComboOptions);
  useGlobalCombo("delete", handleDeleteShortcut, canvasComboOptions);
  useGlobalCombo("backspace", handleDeleteShortcut, canvasComboOptions);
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
      requestAnimationFrame(() =>
        stageRef.current?.fitView({ duration: 400, padding: 0.2 })
      );
    } finally {
      setLoadingSample(false);
    }
  };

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

  const handleSelectEdge = useCallback(
    (edgeId: string) => {
      store.getState().setSelection([]);
      setSelectedEdgeIds([edgeId]);
    },
    [store]
  );

  const renderEdges = useCallback(
    (slot: StageSlotContext) => (
      <CanvasEdgesLayer
        slot={slot}
        relationships={relationships}
        selectedEdgeIds={selectedEdgeIds}
        laterResults={laterResults}
        onSelectEdge={handleSelectEdge}
      />
    ),
    [relationships, selectedEdgeIds, laterResults, handleSelectEdge]
  );

  const renderOverlay = useCallback(
    (slot: StageSlotContext) => (
      <>
        <CanvasTagLayer slot={slot} />
        <AgentPresenceOverlay slot={slot} />
      </>
    ),
    []
  );

  const renderScreenOverlay = useCallback(
    (slot: StageSlotContext) => (
      <>
        <SelectionBar onOpenComposer={openComposer} slot={slot} />
        <PromptComposer prefill={prefill} onClose={onCloseComposer} slot={slot} />
        <AgentPresenceScreenChip slot={slot} />
      </>
    ),
    [openComposer, prefill, onCloseComposer]
  );

  const emptyState = useMemo(
    () =>
      items.length === 0 ? (
        <FlexColumn
          sx={{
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
      ) : null,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [items.length === 0, loadingSample]
  );

  return (
    <CanvasStageHandleContext.Provider value={stageRef}>
      <Box
        ref={boxRef}
        className="nt-canvas-theme nt-creative-canvas-stage"
        data-workflow-editor="true"
        sx={{
          ...freshItemSx,
          ...(dimmedPictureId
            ? {
                [`& .nt-stage-tile[data-stage-item-id="${dimmedPictureId.replace(/["\\]/g, "\\$&")}"]`]:
                  {
                    opacity: 0.55
                  }
              }
            : undefined),
          position: "relative",
          flex: 1,
          minHeight: 0,
          bgcolor: theme.vars.palette.background.default,
          outline: dragOver ? `2px dashed ${theme.vars.palette.primary.main}` : "none",
          outlineOffset: -4
        }}
        onPointerMove={onPointerMove}
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
      >
        <CanvasStage
          ref={stageRef}
          port={port}
          specs={specs}
          tools={customTools}
          interaction={STAGE_INTERACTION}
          background="dots"
          tabStop={keyboard.tabStop}
          onKeyDown={keyboard.onKeyDown}
          onFocus={keyboard.onFocus}
          edges={renderEdges}
          overlay={renderOverlay}
          screenOverlay={renderScreenOverlay}
          emptyState={emptyState}
        />

        <CanvasLinkedStoryboards
          boardIds={storyboardIds}
          stripIds={storyboardStripIds}
        />
        <CanvasToolbar
          onAddImages={onAddImages}
          onGenerateImage={onGenerateImage}
        />
        <CanvasBottomComposer />
      </Box>
    </CanvasStageHandleContext.Provider>
  );
};
