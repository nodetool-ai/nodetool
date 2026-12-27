/**
 * Live Storyboard & Scene Strip container node on the creative canvas.
 *
 * Subscribes to `useStoryboardStore` for live two-way sync with open storyboard
 * tabs, hydrates from `trpcClient.storyboards.get` when the board is not yet in
 * the store, renders the storyboard header and per-scene headers with empty row
 * lanes, and reconciles each visible shot as a first-class child React Flow
 * `StoryboardShotItem` node via `syncStoryboardShots`.
 */

import React, {
  memo,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useState
} from "react";
import { Handle, Position, type NodeProps } from "@xyflow/react";
import { useTheme } from "@mui/material/styles";
import AddIcon from "@mui/icons-material/AddOutlined";
import ExpandLessIcon from "@mui/icons-material/ExpandLess";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import MovieOutlinedIcon from "@mui/icons-material/MovieOutlined";
import OpenInNewIcon from "@mui/icons-material/OpenInNew";
import WbSunnyOutlinedIcon from "@mui/icons-material/WbSunnyOutlined";

import { useCreativeCanvasStoreApi } from "./CreativeCanvasStore";
import type { CanvasNode } from "./CanvasNodes";
import type { CanvasItem, StoryboardShotItem, StoryboardStripItem } from "./types";
import {
  useStoryboardStore,
  type StoryboardBoard
} from "../../stores/storyboard/StoryboardStore";
import { useStoryboardGenerationSubscriptions } from "../../stores/storyboard/StoryboardGenerationStore";
import {
  boardToDocument,
  responseToBoard,
  useStoryboardServerSync
} from "../../hooks/storyboard/useStoryboardServerSync";
import {
  flushStoryboardSave,
  hasStoryboardSaver,
  subscribeStoryboardSavers
} from "../../hooks/storyboard/storyboardSaveRegistry";
import { sceneOrder, type SceneGroup } from "../../lib/storyboard/sceneOrder";
import { useWorkspaceTabsStore } from "../../stores/WorkspaceTabsStore";
import { trpcClient } from "../../trpc/client";
import { queryClient } from "../../queryClient";
import { getErrorMessage } from "../../utils/errorHandling";
import ErrorBanner from "../support/ErrorBanner";
import {
  BORDER_RADIUS,
  Box,
  Caption,
  FlexColumn,
  FlexRow,
  ICON_SIZE,
  InlineEditableText,
  LoadingSpinner,
  SPACING,
  SPACING_PX,
  Text,
  ToolbarIconButton
} from "../ui_primitives";
import {
  SceneClipBracket,
  SceneClipGroupHint,
  SCENE_CLIP_BRACKET_HEIGHT
} from "../storyboard/SceneClipBracket";
import SceneClipStage from "../storyboard/SceneClipStage";
import {
  useSceneClipBrackets,
  type SceneClipBrackets,
  type SceneClipDraft
} from "../storyboard/useSceneClipBrackets";
import { SHOT_STILL_HEIGHT } from "./layout";
import { useCanvasBoard } from "./useCanvasBoard";
import { useShowTakes } from "./useShowTakes";

const SceneClipDialog = React.lazy(
  () => import("../storyboard/SceneClipDialog")
);

/** The strip and lane borders a child shot node does not sit inside. */
const LANE_BORDER_OFFSET = 2;

const hiddenHandleSx = {
  opacity: 0,
  pointerEvents: "none",
  top: "50%",
  left: "50%",
  width: 1,
  height: 1,
  minWidth: 0,
  minHeight: 0,
  border: 0
} as const;

export const UNSCENED_KEY = "__unscened__";
export const STRIP_HEADER_HEIGHT = 44;
export const STRIP_BODY_PADDING = SPACING_PX.md;
export const SCENE_GAP = SPACING_PX.md;
export const SCENE_HEADER_HEIGHT = 36;
export const SCENE_LANE_PADDING_X = SPACING_PX.md;
export const SCENE_LANE_PADDING_Y = SPACING_PX.md;
export const SHOT_WIDTH = 196;
export const SHOT_HEIGHT = 156;
export const SHOT_GAP = SPACING_PX.xl;
export const SHOT_PITCH = SHOT_WIDTH + SHOT_GAP;
export const SCENE_LANE_HEIGHT = SHOT_HEIGHT + SCENE_LANE_PADDING_Y * 2;
export const MIN_STRIP_WIDTH = 460;
export const EMPTY_STRIP_HEIGHT = 220;

export interface StripSceneLayout {
  group: SceneGroup;
  sceneId: string | null;
  sceneKey: string;
  sceneNumber: number;
  collapsed: boolean;
  top: number;
  height: number;
  laneTop: number;
  laneHeight: number;
  shotCount: number;
}

export interface StripLayout {
  width: number;
  height: number;
  scenes: StripSceneLayout[];
  shots: StoryboardShotItem[];
  /** Deterministic node ids of shots belonging to currently collapsed scenes. */
  collapsedShotIds: string[];
  /**
   * Deterministic node ids of all shots present on the board that are not
   * currently rendered in this strip (collapsed scenes or outside a scene filter).
   */
  hiddenShotIds: string[];
}

export const storyboardShotNodeId = (stripId: string, shotId: string): string =>
  `sbshot:${stripId}:${shotId}`;

/**
 * Deterministic geometry for a `StoryboardStripItem` and its child
 * `StoryboardShotItem` nodes. Shared by `StoryboardStripNode` (rendering +
 * child reconciliation) and `CreativeCanvas` (drag-to-reorder drop targets).
 */
export const computeStripLayout = (
  strip: StoryboardStripItem,
  board: StoryboardBoard | undefined
): StripLayout => {
  if (!board) {
    return {
      width: Math.max(strip.width, MIN_STRIP_WIDTH),
      height: Math.max(strip.height, EMPTY_STRIP_HEIGHT),
      scenes: [],
      shots: [],
      collapsedShotIds: [],
      hiddenShotIds: []
    };
  }

  const allGroups = sceneOrder(board.shots, board.screenplay?.scenes);
  const visibleGroups = strip.sceneId
    ? allGroups
        .map((group, index) => ({ group, sceneNumber: index + 1 }))
        .filter(({ group }) => group.sceneId === strip.sceneId)
    : allGroups.map((group, index) => ({ group, sceneNumber: index + 1 }));

  const collapsedSet = new Set(strip.collapsedSceneIds ?? []);
  const scenes: StripSceneLayout[] = [];
  const shots: StoryboardShotItem[] = [];
  const collapsedShotIds: string[] = [];

  let maxCols = 1;
  let currentY = STRIP_HEADER_HEIGHT + STRIP_BODY_PADDING;

  for (const { group, sceneNumber } of visibleGroups) {
    const sceneKey = group.sceneId ?? UNSCENED_KEY;
    const collapsed = collapsedSet.has(sceneKey);
    // Two shots can render as one scene clip, whose bracket sits under them.
    const laneHeight = collapsed
      ? 0
      : group.shots.length > 1
        ? SCENE_LANE_HEIGHT + SCENE_CLIP_BRACKET_HEIGHT
        : SCENE_LANE_HEIGHT;
    const height = SCENE_HEADER_HEIGHT + laneHeight;
    const top = currentY;
    const laneTop = top + SCENE_HEADER_HEIGHT;

    scenes.push({
      group,
      sceneId: group.sceneId,
      sceneKey,
      sceneNumber,
      collapsed,
      top,
      height,
      laneTop,
      laneHeight,
      shotCount: group.shots.length
    });

    if (collapsed) {
      for (const shot of group.shots) {
        collapsedShotIds.push(storyboardShotNodeId(strip.id, shot.id));
      }
    } else {
      if (group.shots.length > maxCols) {
        maxCols = group.shots.length;
      }
      group.shots.forEach((shot, col) => {
        shots.push({
          id: storyboardShotNodeId(strip.id, shot.id),
          type: "storyboard-shot",
          storyboardId: strip.storyboardId,
          shotId: shot.id,
          sceneId: group.sceneId ?? undefined,
          stripId: strip.id,
          parentId: strip.id,
          x: STRIP_BODY_PADDING + SCENE_LANE_PADDING_X + col * SHOT_PITCH,
          y: laneTop + SCENE_LANE_PADDING_Y,
          width: SHOT_WIDTH,
          height: SHOT_HEIGHT,
          createdBy: strip.createdBy
        });
      });
    }

    currentY += height + SCENE_GAP;
  }

  const horizontalChrome = (STRIP_BODY_PADDING + SCENE_LANE_PADDING_X) * 2;
  const width = Math.max(
    MIN_STRIP_WIDTH,
    horizontalChrome + maxCols * SHOT_WIDTH + Math.max(0, maxCols - 1) * SHOT_GAP
  );
  const height =
    scenes.length > 0
      ? currentY - SCENE_GAP + STRIP_BODY_PADDING
      : EMPTY_STRIP_HEIGHT;

  const visibleShotNodeIds = new Set(shots.map((shot) => shot.id));
  const hiddenShotIds: string[] = [];
  for (const shot of board.shots) {
    const nodeId = storyboardShotNodeId(strip.id, shot.id);
    if (!visibleShotNodeIds.has(nodeId)) {
      hiddenShotIds.push(nodeId);
    }
  }

  return { width, height, scenes, shots, collapsedShotIds, hiddenShotIds };
};

/**
 * Persist the current in-store board state back to the server.
 * When a storyboard tab is already open, delegates to its registered saver so
 * both surfaces share one CAS revision stream; otherwise mutates directly.
 */
export const persistStoryboard = async (boardId: string): Promise<void> => {
  if (hasStoryboardSaver(boardId)) {
    await flushStoryboardSave(boardId);
    return;
  }
  const store = useStoryboardStore.getState();
  const board = store.boards[boardId];
  if (!board) {
    return;
  }
  const revision = store.serverRevisions[boardId] ?? undefined;
  try {
    const updated = await trpcClient.storyboards.update.mutate({
      id: boardId,
      baseUpdatedAt: revision,
      name: board.title || "Untitled storyboard",
      document: boardToDocument(board),
      timelineId: board.timelineId
    });
    store.setServerRevision(boardId, updated.updatedAt, board);
    void queryClient.invalidateQueries({ queryKey: [["storyboards"]] });
  } catch (error) {
    console.error("Failed to persist storyboard from canvas strip:", error);
  }
};

interface SceneLaneHeaderProps {
  scene: StripSceneLayout;
  onToggleCollapse: (sceneKey: string) => void;
  onUpdateScene: (sceneId: string, patch: { slugline?: string; lighting?: string }) => void;
  onAddShotToScene: (afterShotId: string | null) => void;
  brackets: SceneClipBrackets;
}

const SceneLaneHeader = memo(
  ({
    scene,
    onToggleCollapse,
    onUpdateScene,
    onAddShotToScene,
    brackets
  }: SceneLaneHeaderProps): React.ReactElement => {
    const theme = useTheme();
    const [editingSlugline, setEditingSlugline] = useState(false);
    const [editingLighting, setEditingLighting] = useState(false);
    const { group, sceneKey, sceneNumber, collapsed } = scene;
    const slugline = group.scene?.slugline ?? "";
    const lighting = group.scene?.lighting ?? "";
    const lastShotId = group.shots[group.shots.length - 1]?.id ?? null;

    return (
      <FlexColumn
        data-testid={`scene-strip-${sceneKey}`}
        sx={{
          height: scene.height,
          flexShrink: 0,
          borderRadius: BORDER_RADIUS.sm,
          border: `1px solid ${theme.vars.palette.divider}`,
          bgcolor: `rgb(${theme.vars.palette.common.onBackgroundChannel} / 0.025)`,
          boxSizing: "border-box",
          overflow: "hidden",
          pointerEvents: "none"
        }}
      >
        <FlexRow
          className="nodrag nopan"
          sx={{
            height: SCENE_HEADER_HEIGHT,
            flexShrink: 0,
            alignItems: "center",
            gap: SPACING.sm,
            px: SPACING.md,
            borderBottom: collapsed ? "none" : `1px solid ${theme.vars.palette.divider}`,
            bgcolor: `rgb(${theme.vars.palette.common.onBackgroundChannel} / 0.03)`,
            boxSizing: "border-box",
            pointerEvents: "auto"
          }}
        >
          <ToolbarIconButton
            icon={collapsed ? <ExpandMoreIcon /> : <ExpandLessIcon />}
            tooltip={collapsed ? "Expand scene" : "Collapse scene"}
            size="small"
            nodrag
            data-testid={`scene-collapse-${sceneKey}`}
            onClick={(event) => {
              event.stopPropagation();
              onToggleCollapse(sceneKey);
            }}
          />
          <Text size="smaller" weight={600} color="secondary" sx={{ whiteSpace: "nowrap" }}>
            {`Scene ${sceneNumber}`}
          </Text>

          {group.sceneId ? (
            <>
              <Box sx={{ flex: 1, minWidth: 100 }}>
                <InlineEditableText
                  value={slugline}
                  editing={editingSlugline}
                  onEditingChange={setEditingSlugline}
                  onCommit={(next) => onUpdateScene(group.sceneId!, { slugline: next })}
                  allowEmpty
                  placeholder="Add slugline…"
                  ariaLabel={`Scene ${sceneNumber} slugline`}
                  className="nodrag nopan"
                  displayAsInput
                  sx={{
                    width: "100%",
                    fontSize: "var(--fontSizeSmall)",
                    fontWeight: 500,
                    color: theme.vars.palette.text.primary
                  }}
                />
              </Box>
              <FlexRow
                sx={{
                  alignItems: "center",
                  gap: SPACING.micro,
                  minWidth: 96,
                  maxWidth: 180,
                  color: theme.vars.palette.text.secondary
                }}
              >
                <WbSunnyOutlinedIcon sx={{ fontSize: ICON_SIZE.xs, flexShrink: 0 }} />
                <InlineEditableText
                  value={lighting}
                  editing={editingLighting}
                  onEditingChange={setEditingLighting}
                  onCommit={(next) => onUpdateScene(group.sceneId!, { lighting: next })}
                  allowEmpty
                  placeholder="Lighting…"
                  ariaLabel={`Scene ${sceneNumber} lighting`}
                  className="nodrag nopan"
                  displayAsInput
                  sx={{
                    width: "100%",
                    fontSize: "var(--fontSizeSmaller)",
                    color: theme.vars.palette.text.secondary
                  }}
                />
              </FlexRow>
            </>
          ) : (
            <Caption color="secondary" sx={{ flex: 1 }}>
              Unscened shots
            </Caption>
          )}

          <Caption color="secondary" sx={{ whiteSpace: "nowrap" }}>
            {`${group.shots.length} shot${group.shots.length === 1 ? "" : "s"}`}
          </Caption>
          <ToolbarIconButton
            icon={<AddIcon />}
            tooltip="Add shot to scene"
            size="small"
            nodrag
            onClick={(event) => {
              event.stopPropagation();
              onAddShotToScene(lastShotId);
            }}
          />
        </FlexRow>

        {!collapsed && (
          <Box
            sx={{
              position: "relative",
              height: scene.laneHeight,
              flexShrink: 0,
              pointerEvents: "none"
            }}
          >
            {group.shots.map((shot, col) => {
              const cell = brackets.cells.get(shot.id);
              const groupShot = brackets.groupable.get(shot.id);
              const left =
                SCENE_LANE_PADDING_X + col * SHOT_PITCH - LANE_BORDER_OFFSET;
              return (
                <React.Fragment key={shot.id}>
                  {(cell || groupShot) && (
                    <Box
                      data-bracket-shot-id={shot.id}
                      className="nodrag nopan"
                      sx={{
                        position: "absolute",
                        left,
                        top: SCENE_LANE_PADDING_Y + SHOT_HEIGHT,
                        width: SHOT_WIDTH,
                        pointerEvents: "auto"
                      }}
                    >
                      {cell ? (
                        <SceneClipBracket {...cell} overhang={SHOT_GAP / 2} />
                      ) : groupShot ? (
                        <SceneClipGroupHint onGroup={groupShot} />
                      ) : null}
                    </Box>
                  )}
                </React.Fragment>
              );
            })}
            {brackets.stage &&
              group.shots.some(
                (shot) => shot.id === brackets.stage?.currentShotId
              ) && (
                // Under the shot node, which clears its still while this plays.
                <Box
                  key="scene-clip-stage"
                  sx={{
                    position: "absolute",
                    left:
                      SCENE_LANE_PADDING_X -
                      LANE_BORDER_OFFSET +
                      group.shots.findIndex(
                        (shot) => shot.id === brackets.stage?.currentShotId
                      ) *
                        SHOT_PITCH,
                    top: SCENE_LANE_PADDING_Y - LANE_BORDER_OFFSET,
                    width: SHOT_WIDTH,
                    height: SHOT_STILL_HEIGHT,
                    pointerEvents: "auto"
                  }}
                >
                  <SceneClipStage {...brackets.stage} />
                </Box>
              )}
          </Box>
        )}
      </FlexColumn>
    );
  }
);

SceneLaneHeader.displayName = "SceneLaneHeader";

const StoryboardStripNodeInner = ({
  id,
  data,
  selected
}: NodeProps<CanvasNode>): React.ReactElement => {
  const item = data.item as StoryboardStripItem;
  const theme = useTheme();
  const canvasStore = useCreativeCanvasStoreApi();
  const { board, loading, loadError } = useCanvasBoard(item.storyboardId);
  const [retryingLoad, setRetryingLoad] = useState(false);
  const [retryError, setRetryError] = useState<string | null>(null);

  const handleRetryLoad = useCallback(
    (event: React.MouseEvent) => {
      event.stopPropagation();
      if (retryingLoad) {
        return;
      }
      setRetryingLoad(true);
      setRetryError(null);
      void trpcClient.storyboards.get
        .query({ id: item.storyboardId })
        .then((res) => {
          const sbStore = useStoryboardStore.getState();
          const serverBoard = responseToBoard(res);
          sbStore.loadBoard(item.storyboardId, serverBoard);
          sbStore.setServerRevision(item.storyboardId, res.updatedAt, {
            ...serverBoard,
            id: item.storyboardId,
            updatedAt: 0
          });
        })
        .catch((error: unknown) => {
          console.error("Failed to reload storyboard for canvas strip:", error);
          setRetryError(getErrorMessage(error, "Storyboard unavailable"));
        })
        .finally(() => {
          setRetryingLoad(false);
        });
    },
    [item.storyboardId, retryingLoad]
  );

  const effectiveError = board ? null : (retryError ?? loadError);
  const effectiveLoading = (loading || retryingLoad) && !board;

  const allGroups = useMemo(
    () => (board ? sceneOrder(board.shots, board.screenplay?.scenes) : []),
    [board]
  );

  const layout = useMemo(() => computeStripLayout(item, board), [item, board]);

  const [sceneClipDraft, setSceneClipDraft] = useState<SceneClipDraft | null>(
    null
  );
  const showTakes = useShowTakes();
  const persistSceneClips = useCallback(
    () => void persistStoryboard(item.storyboardId),
    [item.storyboardId]
  );
  const brackets = useSceneClipBrackets({
    boardId: item.storyboardId,
    surfaceId: id,
    onOpenDraft: setSceneClipDraft,
    openClipLabel: "Takes",
    onOpenClip: ({ boardId, ownerShotId }) => showTakes(boardId, ownerShotId),
    onChange: persistSceneClips
  });

  // Reconcile child `StoryboardShotItem` nodes and strip bounds whenever the
  // board, scene collapse state, or visible shots change.
  useEffect(() => {
    if (!board) {
      return;
    }
    canvasStore.getState().syncStoryboardShots(
      id,
      layout.shots,
      {
        width: layout.width,
        height: layout.height
      },
      layout.hiddenShotIds
    );
  }, [
    board,
    canvasStore,
    id,
    layout.hiddenShotIds,
    layout.height,
    layout.shots,
    layout.width
  ]);

  const handleToggleCollapse = useCallback(
    (sceneKey: string) => {
      const next = new Set(item.collapsedSceneIds ?? []);
      if (next.has(sceneKey)) {
        next.delete(sceneKey);
      } else {
        next.add(sceneKey);
      }
      canvasStore
        .getState()
        .updateItem(id, { collapsedSceneIds: [...next] } as Partial<CanvasItem>, false);
    },
    [canvasStore, id, item.collapsedSceneIds]
  );

  const handleUpdateScene = useCallback(
    (sceneId: string, patch: { slugline?: string; lighting?: string }) => {
      useStoryboardStore.getState().updateScene(item.storyboardId, sceneId, patch);
      void persistStoryboard(item.storyboardId);
    },
    [item.storyboardId]
  );

  const handleAddShot = useCallback(
    (afterShotId?: string | null) => {
      const sb = useStoryboardStore.getState();
      if (afterShotId) {
        sb.insertShot(item.storyboardId, afterShotId);
      } else {
        sb.addShot(item.storyboardId);
      }
      void persistStoryboard(item.storyboardId);
    },
    [item.storyboardId]
  );

  const handleAddScene = useCallback(() => {
    const lastSceneId = allGroups[allGroups.length - 1]?.sceneId ?? null;
    useStoryboardStore.getState().createScene(item.storyboardId, lastSceneId);
    void persistStoryboard(item.storyboardId);
  }, [allGroups, item.storyboardId]);

  const handleOpenInTab = useCallback(() => {
    useWorkspaceTabsStore.getState().openTab({
      type: "storyboard",
      ref: item.storyboardId,
      mode: "edit",
      title: board?.title || "Storyboard"
    });
  }, [board?.title, item.storyboardId]);

  const totalShots = board?.shots.length ?? 0;

  return (
    <Box
      data-testid={`storyboard-strip-node-${item.storyboardId}`}
      sx={{ position: "relative", width: "100%", height: "100%" }}
    >
      <Handle type="source" position={Position.Top} style={hiddenHandleSx} isConnectable={false} />
      <Handle type="target" position={Position.Top} style={hiddenHandleSx} isConnectable={false} />

      <FlexColumn
        sx={{
          width: "100%",
          height: "100%",
          borderRadius: BORDER_RADIUS.md,
          bgcolor: theme.vars.palette.background.paper,
          border: `1px solid ${
            selected ? theme.vars.palette.primary.main : theme.vars.palette.divider
          }`,
          boxShadow: theme.shadows[4],
          overflow: "hidden",
          boxSizing: "border-box"
        }}
      >
        {/* Strip header bar */}
        <FlexRow
          sx={{
            height: STRIP_HEADER_HEIGHT,
            flexShrink: 0,
            alignItems: "center",
            gap: SPACING.sm,
            px: SPACING.lg,
            borderBottom: `1px solid ${theme.vars.palette.divider}`,
            bgcolor: `rgb(${theme.vars.palette.common.onBackgroundChannel} / 0.03)`,
            boxSizing: "border-box"
          }}
        >
          <MovieOutlinedIcon sx={{ fontSize: ICON_SIZE.sm, color: theme.vars.palette.primary.main }} />
          <Text size="normal" weight={600} lineClamp={1} sx={{ flex: 1 }}>
            {board?.title || "Storyboard"}
          </Text>
          <Caption color="secondary" sx={{ whiteSpace: "nowrap" }}>
            {`${allGroups.length} scene${allGroups.length === 1 ? "" : "s"} · ${totalShots} shot${totalShots === 1 ? "" : "s"}`}
          </Caption>
          <FlexRow className="nodrag nopan" sx={{ alignItems: "center", gap: SPACING.xs }}>
            {!item.sceneId && (
              <Box
                component="button"
                type="button"
                onClick={(event: React.MouseEvent) => {
                  event.stopPropagation();
                  handleAddScene();
                }}
                sx={{
                  border: `1px solid ${theme.vars.palette.divider}`,
                  borderRadius: BORDER_RADIUS.sm,
                  bgcolor: "transparent",
                  color: theme.vars.palette.text.secondary,
                  px: SPACING.sm,
                  py: SPACING.micro,
                  cursor: "pointer",
                  font: "inherit",
                  fontSize: "var(--fontSizeSmaller)",
                  "&:hover": {
                    color: theme.vars.palette.text.primary,
                    borderColor: theme.vars.palette.primary.main
                  }
                }}
              >
                + Scene
              </Box>
            )}
            <Box
              component="button"
              type="button"
              onClick={(event: React.MouseEvent) => {
                event.stopPropagation();
                handleAddShot(
                  layout.scenes[layout.scenes.length - 1]?.group.shots.slice(-1)[0]?.id ?? null
                );
              }}
              sx={{
                border: `1px solid ${theme.vars.palette.divider}`,
                borderRadius: BORDER_RADIUS.sm,
                bgcolor: "transparent",
                color: theme.vars.palette.text.secondary,
                px: SPACING.sm,
                py: SPACING.micro,
                cursor: "pointer",
                font: "inherit",
                fontSize: "var(--fontSizeSmaller)",
                "&:hover": {
                  color: theme.vars.palette.text.primary,
                  borderColor: theme.vars.palette.primary.main
                }
              }}
            >
              + Shot
            </Box>
            <ToolbarIconButton
              icon={<OpenInNewIcon />}
              tooltip="Open storyboard in tab"
              size="small"
              nodrag
              onClick={(event) => {
                event.stopPropagation();
                handleOpenInTab();
              }}
            />
          </FlexRow>
        </FlexRow>

        {/* Scene lanes body (non-blocking for child StoryboardShotNode items) */}
        <FlexColumn
          sx={{
            flex: 1,
            minHeight: 0,
            p: SPACING.md,
            gap: SPACING.md,
            pointerEvents: "none",
            boxSizing: "border-box"
          }}
        >
          {effectiveLoading ? (
            <FlexRow sx={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
              <LoadingSpinner size="small" />
            </FlexRow>
          ) : effectiveError ? (
            <FlexRow
              className="nodrag nopan"
              sx={{
                flex: 1,
                alignItems: "center",
                justifyContent: "center",
                p: SPACING.md,
                pointerEvents: "auto"
              }}
            >
              <ErrorBanner
                compact
                report={{
                  source: "operation-failure",
                  summary: "Failed to load storyboard on canvas",
                  errorText: effectiveError
                }}
                onRetry={handleRetryLoad}
                sx={{ maxWidth: "100%" }}
              >
                {effectiveError}
              </ErrorBanner>
            </FlexRow>
          ) : layout.scenes.length === 0 ? (
            <FlexColumn
              sx={{
                flex: 1,
                alignItems: "center",
                justifyContent: "center",
                gap: SPACING.sm,
                p: SPACING.lg
              }}
            >
              <Caption color="secondary">
                {item.sceneId ? "This scene has no shots yet." : "This storyboard has no shots yet."}
              </Caption>
            </FlexColumn>
          ) : (
            layout.scenes.map((scene) => (
              <SceneLaneHeader
                key={scene.sceneKey}
                scene={scene}
                onToggleCollapse={handleToggleCollapse}
                onUpdateScene={handleUpdateScene}
                onAddShotToScene={handleAddShot}
                brackets={brackets}
              />
            ))
          )}
        </FlexColumn>
      </FlexColumn>
      {sceneClipDraft && (
        // A portal's events still bubble to the node through React.
        <Box
          className="nodrag nopan"
          onClick={(event) => event.stopPropagation()}
          onDoubleClick={(event) => event.stopPropagation()}
          onKeyDown={(event) => event.stopPropagation()}
          onPointerDown={(event) => event.stopPropagation()}
        >
          <Suspense fallback={null}>
            <SceneClipDialog
              boardId={item.storyboardId}
              sceneShots={sceneClipDraft.sceneShots}
              clip={sceneClipDraft.clip}
              saved={sceneClipDraft.saved}
              onClose={() => {
                setSceneClipDraft(null);
                persistSceneClips();
              }}
            />
          </Suspense>
        </Box>
      )}
    </Box>
  );
};

export const StoryboardStripNode = memo(StoryboardStripNodeInner);
StoryboardStripNode.displayName = "StoryboardStripNode";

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
 * Keeps every storyboard behind a strip or a take on this canvas synced
 * with server updates (such as agent edits) when no storyboard tab already
 * owns that board's saver.
 */
export const CanvasLinkedStoryboards = memo(
  ({ boardIds }: { boardIds: readonly string[] }): React.ReactElement => (
    <>
      {boardIds.map((boardId) => (
        <CanvasBoardSyncSession key={boardId} boardId={boardId} />
      ))}
    </>
  )
);
CanvasLinkedStoryboards.displayName = "CanvasLinkedStoryboards";
