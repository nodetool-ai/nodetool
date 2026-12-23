/**
 * First-class React Flow node for an individual storyboard shot on the
 * creative canvas (`type: "storyboard-shot"`).
 *
 * Subscribes live to `useStoryboardStore` for the shot's keyframe and metadata,
 * exposes hidden source/target handles for React Flow arrows, mirrors
 * `ImageNodeView`'s decision styling (`picked` / `set_aside` / `approved`),
 * and accepts image asset drops directly onto the shot card.
 */

import React, { memo, useMemo, useState } from "react";
import { Handle, Position, type NodeProps } from "@xyflow/react";
import { useTheme } from "@mui/material/styles";
import type { Shot } from "@nodetool-ai/protocol";

import { useCreativeCanvas } from "./CreativeCanvasStore";
import type { CanvasNode } from "./CanvasNodes";
import { SHOT_STILL_HEIGHT } from "./layout";
import { placeInShot } from "./placeInShot";
import type { StoryboardShotItem, StoryboardStripItem } from "./types";
import { deserializeDragData } from "../../lib/dragdrop/serialization";
import { useStoryboardStore } from "../../stores/storyboard/StoryboardStore";
import { useSceneClipPlaybackStore } from "../../stores/storyboard/SceneClipPlaybackStore";
import { useNotificationStore } from "../../stores/NotificationStore";
import { getErrorMessage } from "../../utils/errorHandling";
import { assetLocator } from "../../utils/mediaRef";
import {
  BORDER_RADIUS,
  Box,
  Caption,
  FlexColumn,
  FlexRow,
  MOTION,
  ResponsiveImage,
  SPACING,
  Text,
  reducedMotion
} from "../ui_primitives";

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

const shotKeyframeLocator = (shot: Shot | undefined): string | null => {
  if (shot?.keyframe?.asset_id) {
    return assetLocator(shot.keyframe.asset_id);
  }
  if (shot?.keyframe?.uri) {
    return shot.keyframe.uri;
  }
  return null;
};

const formatShotNumber = (index: number): string => String(index + 1).padStart(2, "0");

const StoryboardShotNodeInner = ({
  id,
  data,
  selected
}: NodeProps<CanvasNode>): React.ReactElement => {
  const item = data.item as StoryboardShotItem;
  const theme = useTheme();
  const [dragOver, setDragOver] = useState(false);

  const canvasDropTarget = useCreativeCanvas((state) => state.dropTargetShotId === id);
  const projectId = useCreativeCanvas((state) => state.projectId);
  const isDropTarget = dragOver || canvasDropTarget;

  const board = useStoryboardStore((state) => state.boards[item.storyboardId]);
  const shot = useMemo(
    () => board?.shots.find((candidate) => candidate.id === item.shotId),
    [board?.shots, item.shotId]
  );
  const shotIndex = useMemo(() => {
    if (!board?.shots) {
      return 0;
    }
    const idx = board.shots.findIndex((candidate) => candidate.id === item.shotId);
    return idx >= 0 ? idx : (shot?.index ?? 0);
  }, [board?.shots, item.shotId, shot?.index]);

  const focused = useCreativeCanvas((state) => {
    const strip = state.items.find(
      (candidate): candidate is StoryboardStripItem =>
        candidate.id === item.stripId && candidate.type === "storyboard-strip"
    );
    return strip?.focusShotId === item.shotId;
  });

  // While the shot's window of a scene clip plays, the strip's player shows
  // through this node in place of the still.
  const playing = useSceneClipPlaybackStore(
    (state) =>
      state.playback?.surfaceId === item.stripId &&
      state.playback.currentShotId === item.shotId
  );
  const togglePlayingClip = useSceneClipPlaybackStore((state) =>
    playing ? state.playback?.toggle : undefined
  );

  const setAside = item.status === "set_aside";
  const picked = item.status === "picked";
  const approved = item.status === "approved";

  const locator = shotKeyframeLocator(shot);
  const badge = formatShotNumber(shotIndex);
  const caption =
    shot?.slug?.trim() || shot?.action?.trim() || `Shot ${badge}`;

  const handleDragOver = (event: React.DragEvent): void => {
    event.preventDefault();
    event.stopPropagation();
    if (!dragOver) {
      setDragOver(true);
    }
  };

  const handleDragLeave = (event: React.DragEvent): void => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setDragOver(false);
    }
  };

  const applyKeyframeAsset = (assetId: string): void => {
    void placeInShot({
      storyboardId: item.storyboardId,
      shotId: item.shotId,
      source: { kind: "asset", assetId },
      projectId,
      shotNodeId: id
    }).catch((err: unknown) => {
      useNotificationStore.getState().addNotification({
        type: "error",
        alert: true,
        dismissable: true,
        content: getErrorMessage(err, "Could not update shot still")
      });
    });
  };

  const handleDrop = (event: React.DragEvent): void => {
    event.preventDefault();
    event.stopPropagation();
    setDragOver(false);

    const drag = deserializeDragData(event.dataTransfer);
    if (drag?.type === "asset" && drag.payload.content_type?.startsWith("image/")) {
      applyKeyframeAsset(drag.payload.id);
      return;
    }
    if (drag?.type === "chat-media" && drag.payload.type === "image_url") {
      const uri = drag.payload.image.uri ?? "";
      const match = /^asset:\/\/([0-9a-f]{32})/i.exec(uri);
      const assetId = drag.payload.image.asset_id ?? match?.[1];
      if (assetId) {
        applyKeyframeAsset(assetId);
      }
    }
  };

  const outlineColor = isDropTarget
    ? theme.vars.palette.primary.main
    : picked || approved
      ? theme.vars.palette.success.main
      : selected
        ? theme.vars.palette.primary.main
        : focused
          ? `rgb(${theme.vars.palette.primary.mainChannel} / 0.65)`
          : "transparent";

  return (
    <Box
      data-testid={`storyboard-shot-node-${item.shotId}`}
      data-drop-target={isDropTarget ? "true" : undefined}
      data-bracket-shot-id={item.shotId}
      data-playing={playing ? "true" : undefined}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      sx={{
        position: "relative",
        width: "100%",
        height: "100%"
      }}
    >
      <Handle
        type="source"
        position={Position.Top}
        style={hiddenHandleSx}
        isConnectable={false}
      />
      <Handle
        type="target"
        position={Position.Top}
        style={hiddenHandleSx}
        isConnectable={false}
      />

      <FlexColumn
        sx={{
          width: "100%",
          height: "100%",
          borderRadius: BORDER_RADIUS.sm,
          bgcolor: playing
            ? "transparent"
            : theme.vars.palette.background.default,
          border: `1px solid ${
            isDropTarget || selected
              ? theme.vars.palette.primary.main
              : theme.vars.palette.divider
          }`,
          outline:
            outlineColor !== "transparent"
              ? `${isDropTarget || picked || approved ? 3 : 2}px solid ${outlineColor}`
              : "none",
          outlineOffset: isDropTarget ? 2 : picked || approved ? 3 : 1,
          boxShadow: isDropTarget
            ? `0 0 0 4px rgb(${theme.vars.palette.primary.mainChannel} / 0.28)`
            : "none",
          overflow: "hidden",
          boxSizing: "border-box",
          opacity: setAside && !isDropTarget ? 0.32 : 1,
          filter: setAside && !isDropTarget ? "grayscale(0.9)" : "none",
          transition: MOTION.all,
          ...reducedMotion({ transition: MOTION.none })
        }}
      >
        <FlexRow
          align="center"
          justify="center"
          onClick={togglePlayingClip}
          sx={{
            position: "relative",
            width: "100%",
            height: SHOT_STILL_HEIGHT,
            flexShrink: 0,
            bgcolor: playing
              ? "transparent"
              : theme.vars.palette.background.paper,
            overflow: "hidden",
            cursor: playing ? "pointer" : undefined
          }}
        >
          {playing ? null : locator ? (
            <ResponsiveImage
              locator={locator}
              preferThumbnail
              alt={caption}
              fit="cover"
              sx={{ width: "100%", height: "100%", pointerEvents: "none" }}
            />
          ) : (
            <Caption color="secondary">{`Shot ${badge}`}</Caption>
          )}

          {isDropTarget && (
            <FlexRow
              align="center"
              justify="center"
              sx={{
                position: "absolute",
                inset: 0,
                bgcolor: `rgb(${theme.vars.palette.primary.mainChannel} / 0.24)`,
                pointerEvents: "none"
              }}
            >
              <Box
                sx={{
                  px: SPACING.md,
                  py: SPACING.xs,
                  borderRadius: BORDER_RADIUS.pill,
                  bgcolor: theme.vars.palette.primary.main,
                  color: theme.vars.palette.primary.contrastText
                }}
              >
                <Text size="smaller" weight={600} color="inherit">
                  {locator ? "Replace still" : "Place still"}
                </Text>
              </Box>
            </FlexRow>
          )}

          {/* Shot index badge */}
          <Box
            sx={{
              position: "absolute",
              top: SPACING.xs,
              left: SPACING.xs,
              px: SPACING.xs,
              py: SPACING.micro,
              borderRadius: BORDER_RADIUS.xs,
              bgcolor: `rgb(${theme.vars.palette.background.defaultChannel} / 0.84)`
            }}
          >
            <Text size="smaller" weight={600}>
              {badge}
            </Text>
          </Box>

          {/* Decision or focus badge */}
          {(picked || approved || setAside) ? (
            <Box
              sx={{
                position: "absolute",
                top: SPACING.xs,
                right: SPACING.xs,
                px: SPACING.sm,
                py: SPACING.micro,
                borderRadius: BORDER_RADIUS.pill,
                bgcolor:
                  picked || approved
                    ? theme.vars.palette.success.main
                    : theme.vars.palette.background.paper,
                color:
                  picked || approved
                    ? theme.vars.palette.success.contrastText
                    : theme.vars.palette.text.primary
              }}
            >
              <Text size="smaller" weight={600} color="inherit">
                {approved ? "Approved" : picked ? "Picked" : "Set aside"}
              </Text>
            </Box>
          ) : focused ? (
            <Box
              sx={{
                position: "absolute",
                top: SPACING.xs,
                right: SPACING.xs,
                px: SPACING.xs,
                py: SPACING.micro,
                borderRadius: BORDER_RADIUS.pill,
                bgcolor: theme.vars.palette.primary.main,
                color: theme.vars.palette.primary.contrastText
              }}
            >
              <Text size="smaller" weight={600} color="inherit">
                Focus
              </Text>
            </Box>
          ) : null}
        </FlexRow>

        <FlexColumn sx={{ px: SPACING.sm, py: SPACING.xs, flex: 1, justifyContent: "center" }}>
          <Text size="smaller" weight={500} lineClamp={2} title={caption}>
            {caption}
          </Text>
        </FlexColumn>
      </FlexColumn>

      {item.reason && (
        <Box
          sx={{
            position: "absolute",
            top: "100%",
            left: 0,
            right: 0,
            pt: SPACING.xs,
            opacity: setAside ? 0.5 : 1,
            pointerEvents: "none"
          }}
        >
          <Text size="smaller" color={theme.vars.palette.success.main} lineClamp={2}>
            {`Why: ${item.reason}`}
          </Text>
        </Box>
      )}
    </Box>
  );
};

export const StoryboardShotNode = memo(StoryboardShotNodeInner);
StoryboardShotNode.displayName = "StoryboardShotNode";
