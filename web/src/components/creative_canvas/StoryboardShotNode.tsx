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
import type { Shot } from "@nodetool-ai/protocol";

import { useCreativeCanvas } from "./CreativeCanvasStore";
import type { CanvasNodeProps } from "./CanvasNodes";
import { SHOT_STILL_HEIGHT } from "./layout";
import { placeInShot } from "./placeInShot";
import type { StoryboardShotItem } from "./types";
import { deserializeDragData } from "../../lib/dragdrop/serialization";
import {
  useCanvasSceneClipPlaybackStore,
  useCanvasStoryboardStore
} from "./creativeCanvasHost";
import { useNotificationStore } from "../../stores/NotificationStore";
import { getErrorMessage } from "../../utils/errorHandling";
import { assetLocator } from "../../utils/mediaRef";
import { Box, Caption, FlexColumn, FlexRow, ResponsiveImage, Text } from "../ui_primitives";
import "./StoryboardShotNode.css";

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
}: CanvasNodeProps): React.ReactElement => {
  const item = data.item as StoryboardShotItem;
  const [dragOver, setDragOver] = useState(false);

  const canvasDropTarget = useCreativeCanvas((state) => state.dropTargetShotId === id);
  const projectId = useCreativeCanvas((state) => state.projectId);
  const isDropTarget = dragOver || canvasDropTarget;

  const board = useCanvasStoryboardStore((state) => state.boards[item.storyboardId]);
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
    const strip = state.itemsById[item.stripId];
    return strip?.type === "storyboard-strip" && strip.focusShotId === item.shotId;
  });

  // While the shot's window of a scene clip plays, the strip's player shows
  // through this node in place of the still.
  const playing = useCanvasSceneClipPlaybackStore(
    (state) =>
      state.playback?.surfaceId === item.stripId &&
      state.playback.currentShotId === item.shotId
  );
  const togglePlayingClip = useCanvasSceneClipPlaybackStore((state) =>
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

  const outlineState = isDropTarget
    ? "drop"
    : picked || approved
      ? "picked"
      : selected
        ? "selected"
        : focused
          ? "focused"
          : undefined;

  return (
    <Box
      data-testid={`storyboard-shot-node-${item.shotId}`}
      data-drop-target={isDropTarget ? "true" : undefined}
      data-bracket-shot-id={item.shotId}
      data-playing={playing ? "true" : undefined}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className="nt-web-storyboard-shot-node-8ee86f-sx-1"
    >
      <FlexColumn
        data-playing={playing ? "true" : undefined}
        data-outline={outlineState}
        data-selected={selected ? "true" : undefined}
        data-set-aside={setAside && !isDropTarget ? "true" : undefined}
        className="nt-web-storyboard-shot-node-8ee86f-sx-2"
      >
        <FlexRow
          align="center"
          justify="center"
          onClick={togglePlayingClip}
          data-playing={playing ? "true" : undefined}
          style={{ height: SHOT_STILL_HEIGHT }}
          className="nt-web-storyboard-shot-node-8ee86f-sx-3"
        >
          {playing ? null : locator ? (
            <ResponsiveImage
              locator={locator}
              preferThumbnail
              alt={caption}
              fit="cover"
              className="nt-web-storyboard-shot-node-8ee86f-sx-4"
            />
          ) : (
            <Caption color="secondary">{`Shot ${badge}`}</Caption>
          )}

          {isDropTarget && (
            <FlexRow
              align="center"
              justify="center"
              className="nt-web-storyboard-shot-node-8ee86f-sx-5"
            >
              <Box className="nt-web-storyboard-shot-node-8ee86f-sx-6">
                <Text size="smaller" weight={600} color="inherit">
                  {locator ? "Replace still" : "Place still"}
                </Text>
              </Box>
            </FlexRow>
          )}

          {/* Shot index badge */}
          <Box className="nt-web-storyboard-shot-node-8ee86f-sx-7">
            <Text size="smaller" weight={600}>
              {badge}
            </Text>
          </Box>

          {/* Decision or focus badge */}
          {(picked || approved || setAside) ? (
            <Box
              data-highlighted={picked || approved ? "true" : undefined}
              className="nt-web-storyboard-shot-node-8ee86f-sx-8"
            >
              <Text size="smaller" weight={600} color="inherit">
                {approved ? "Approved" : picked ? "Picked" : "Set aside"}
              </Text>
            </Box>
          ) : focused ? (
            <Box className="nt-web-storyboard-shot-node-8ee86f-sx-9">
              <Text size="smaller" weight={600} color="inherit">
                Focus
              </Text>
            </Box>
          ) : null}
        </FlexRow>

        <FlexColumn className="nt-web-storyboard-shot-node-8ee86f-sx-10">
          <Text size="smaller" weight={500} lineClamp={2} title={caption}>
            {caption}
          </Text>
        </FlexColumn>
      </FlexColumn>

      {item.reason && (
        <Box
          data-set-aside={setAside ? "true" : undefined}
          className="nt-web-storyboard-shot-node-8ee86f-sx-11"
        >
          <Text size="smaller" color="inherit" lineClamp={2}>
            {`Why: ${item.reason}`}
          </Text>
        </Box>
      )}
    </Box>
  );
};

export const StoryboardShotNode = memo(StoryboardShotNodeInner);
StoryboardShotNode.displayName = "StoryboardShotNode";
