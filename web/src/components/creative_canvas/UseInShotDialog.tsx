/**
 * UseInShotDialog
 *
 * Commits a selected canvas ImageItem into a storyboard shot as a new keyframe
 * version, with a side-by-side Before / After preview. Auto-targets the
 * storyboard and shot from any `storyboard-strip` on the canvas, while letting
 * the user pick any storyboard in the project and any shot in it.
 */

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useTheme } from "@mui/material/styles";
import type { ImageRef, Shot } from "@nodetool-ai/protocol";

import { useCreativeCanvas, useCreativeCanvasStoreApi } from "./CreativeCanvasStore";
import { getMedia, useMediaUrl } from "./mediaStore";
import type { ImageItem, StoryboardStripItem } from "./types";
import {
  BORDER_RADIUS,
  Box,
  Caption,
  Dialog,
  FlexColumn,
  FlexRow,
  LoadingSpinner,
  ResponsiveImage,
  SPACING,
  SelectField,
  Text,
  type SelectOption
} from "../ui_primitives";
import { trpc, trpcClient } from "../../trpc/client";
import {
  sameMediaRef,
  useStoryboardStore
} from "../../stores/storyboard/StoryboardStore";
import {
  boardToDocument,
  responseToBoard
} from "../../hooks/storyboard/useStoryboardServerSync";
import {
  flushStoryboardSave,
  hasStoryboardSaver
} from "../../hooks/storyboard/storyboardSaveRegistry";
import { useAssetStore } from "../../stores/AssetStore";
import { useNotificationStore } from "../../stores/NotificationStore";
import { assetLocator } from "../../utils/mediaRef";
import { asResolvedMediaUrl } from "../../utils/resolveMediaUri";
import { getErrorMessage } from "../../utils/errorHandling";

export interface UseInShotDialogProps {
  open: boolean;
  image: ImageItem;
  onClose: () => void;
}

const formatShotLabel = (shot: Shot): string => {
  const num = shot.index + 1;
  const slug = shot.slug?.trim();
  return slug ? `Shot ${num} · ${slug}` : `Shot ${num}`;
};

export const UseInShotDialog: React.FC<UseInShotDialogProps> = ({
  open,
  image,
  onClose
}) => {
  const theme = useTheme();
  const canvasStore = useCreativeCanvasStoreApi();
  const items = useCreativeCanvas((state) => state.items);
  const projectId = useCreativeCanvas((state) => state.projectId);
  const utils = trpc.useUtils();

  const stripItem = useMemo(
    () =>
      items.find(
        (item): item is StoryboardStripItem => item.type === "storyboard-strip"
      ),
    [items]
  );

  const storyboardsQuery = trpc.storyboards.list.useQuery(
    projectId ? { projectId } : {},
    { enabled: open }
  );

  const boards = useStoryboardStore((state) => state.boards);

  const storyboardOptions = useMemo<SelectOption[]>(() => {
    const seen = new Set<string>();
    const options: SelectOption[] = [];

    for (const entry of storyboardsQuery.data ?? []) {
      seen.add(entry.id);
      options.push({
        value: entry.id,
        label: entry.name?.trim() || "Untitled storyboard"
      });
    }

    for (const [id, board] of Object.entries(boards)) {
      if (!seen.has(id)) {
        seen.add(id);
        options.push({
          value: id,
          label: board.title?.trim() || "Untitled storyboard"
        });
      }
    }

    return options;
  }, [storyboardsQuery.data, boards]);

  const [selectedStoryboardId, setSelectedStoryboardId] = useState<string>(
    () => stripItem?.storyboardId ?? image.usedInShot?.storyboardId ?? ""
  );
  const [selectedShotId, setSelectedShotId] = useState<string>(
    () => stripItem?.focusShotId ?? image.usedInShot?.shotId ?? ""
  );
  const [loadingBoard, setLoadingBoard] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Pick a default storyboard once options arrive if none is selected yet.
  useEffect(() => {
    if (!open) {
      return;
    }
    if (selectedStoryboardId) {
      return;
    }
    const preferred =
      stripItem?.storyboardId ??
      image.usedInShot?.storyboardId ??
      (storyboardOptions[0] ? String(storyboardOptions[0].value) : "");
    if (preferred) {
      setSelectedStoryboardId(preferred);
    }
  }, [
    open,
    selectedStoryboardId,
    stripItem?.storyboardId,
    image.usedInShot?.storyboardId,
    storyboardOptions
  ]);

  // Hydrate the selected storyboard into StoryboardStore if not already loaded.
  useEffect(() => {
    if (!open || !selectedStoryboardId) {
      return;
    }
    if (useStoryboardStore.getState().getBoard(selectedStoryboardId)) {
      return;
    }
    let cancelled = false;
    setLoadingBoard(true);
    setError(null);
    trpcClient.storyboards.get
      .query({ id: selectedStoryboardId })
      .then((res) => {
        if (cancelled) {
          return;
        }
        const sbStore = useStoryboardStore.getState();
        sbStore.loadBoard(selectedStoryboardId, responseToBoard(res));
        sbStore.setServerRevision(selectedStoryboardId, res.updatedAt);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(getErrorMessage(err, "Could not load storyboard"));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingBoard(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [open, selectedStoryboardId]);

  const selectedBoard = useStoryboardStore((state) =>
    selectedStoryboardId ? state.boards[selectedStoryboardId] : undefined
  );

  const orderedShots = useMemo<Shot[]>(() => {
    const shots = selectedBoard?.shots ?? [];
    return [...shots].sort((a, b) => a.index - b.index);
  }, [selectedBoard?.shots]);

  const shotOptions = useMemo<SelectOption[]>(
    () =>
      orderedShots.map((shot) => ({
        value: shot.id,
        label: formatShotLabel(shot)
      })),
    [orderedShots]
  );

  // Auto-target shot when the board's shots load or change.
  useEffect(() => {
    if (!open || orderedShots.length === 0) {
      return;
    }
    if (orderedShots.some((shot) => shot.id === selectedShotId)) {
      return;
    }
    if (
      selectedStoryboardId === stripItem?.storyboardId &&
      stripItem?.focusShotId &&
      orderedShots.some((shot) => shot.id === stripItem.focusShotId)
    ) {
      setSelectedShotId(stripItem.focusShotId);
      return;
    }
    if (
      selectedStoryboardId === image.usedInShot?.storyboardId &&
      image.usedInShot?.shotId &&
      orderedShots.some((shot) => shot.id === image.usedInShot?.shotId)
    ) {
      setSelectedShotId(image.usedInShot.shotId);
      return;
    }
    if (
      selectedStoryboardId === stripItem?.storyboardId &&
      stripItem?.sceneId
    ) {
      const inScene = orderedShots.find(
        (shot) => shot.scene_id === stripItem.sceneId
      );
      if (inScene) {
        setSelectedShotId(inScene.id);
        return;
      }
    }
    setSelectedShotId(orderedShots[0].id);
  }, [
    open,
    orderedShots,
    selectedShotId,
    selectedStoryboardId,
    stripItem?.storyboardId,
    stripItem?.focusShotId,
    stripItem?.sceneId,
    image.usedInShot?.storyboardId,
    image.usedInShot?.shotId
  ]);

  const selectedShot = useMemo(
    () => orderedShots.find((shot) => shot.id === selectedShotId),
    [orderedShots, selectedShotId]
  );

  const localMediaUrl = useMediaUrl(
    image.assetId ? undefined : image.mediaKey
  );

  const handleStoryboardChange = useCallback((value: string) => {
    setSelectedStoryboardId(value);
    setSelectedShotId("");
    setError(null);
  }, []);

  const handleShotChange = useCallback((value: string) => {
    setSelectedShotId(value);
    setError(null);
  }, []);

  const handleConfirm = useCallback(async () => {
    if (!selectedStoryboardId || !selectedShotId) {
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      let resolvedAssetId = image.assetId;
      if (!resolvedAssetId) {
        const blob = await getMedia(image.mediaKey);
        if (!blob) {
          throw new Error("Selected canvas image data is unavailable.");
        }
        const ext = blob.type === "image/jpeg" ? "jpg" : "png";
        const file = new File([blob], `canvas-image-${image.id}.${ext}`, {
          type: blob.type || "image/png"
        });
        const asset = await useAssetStore
          .getState()
          .createAsset(file, undefined, undefined, undefined, "file", projectId);
        resolvedAssetId = asset.id;
      }

      const keyframeRef: ImageRef = {
        type: "image",
        uri: assetLocator(resolvedAssetId),
        asset_id: resolvedAssetId
      };

      const sbStore = useStoryboardStore.getState();
      if (!sbStore.getBoard(selectedStoryboardId)) {
        const res = await trpcClient.storyboards.get.query({
          id: selectedStoryboardId
        });
        sbStore.loadBoard(selectedStoryboardId, responseToBoard(res));
        sbStore.setServerRevision(selectedStoryboardId, res.updatedAt);
      }

      sbStore.appendShotKeyframeVersion(
        selectedStoryboardId,
        selectedShotId,
        keyframeRef
      );

      const updatedShot = useStoryboardStore
        .getState()
        .getBoard(selectedStoryboardId)
        ?.shots.find((shot) => shot.id === selectedShotId);
      const versions =
        updatedShot?.keyframe_versions ??
        (updatedShot?.keyframe ? [updatedShot.keyframe] : []);
      const versionIndex = versions.findIndex((version) =>
        sameMediaRef(version, keyframeRef)
      );
      if (versionIndex >= 0) {
        useStoryboardStore
          .getState()
          .acceptKeyframeVersion(
            selectedStoryboardId,
            selectedShotId,
            versionIndex
          );
      }

      if (hasStoryboardSaver(selectedStoryboardId)) {
        const saveResult = await flushStoryboardSave(selectedStoryboardId);
        if (!saveResult.ok) {
          throw new Error(saveResult.error);
        }
      } else {
        const updatedBoard = useStoryboardStore
          .getState()
          .getBoard(selectedStoryboardId);
        if (updatedBoard) {
          const baseUpdatedAt =
            useStoryboardStore.getState().serverRevisions[selectedStoryboardId];
          const saved = await trpcClient.storyboards.update.mutate({
            id: selectedStoryboardId,
            ...(baseUpdatedAt ? { baseUpdatedAt } : {}),
            name: updatedBoard.title || "Untitled storyboard",
            document: boardToDocument(updatedBoard),
            timelineId: updatedBoard.timelineId
          });
          useStoryboardStore
            .getState()
            .setServerRevision(selectedStoryboardId, saved.updatedAt);
        }
      }

      void utils.storyboards.get.invalidate({ id: selectedStoryboardId });
      void utils.storyboards.list.invalidate();

      canvasStore.getState().updateItem(image.id, {
        assetId: resolvedAssetId,
        status: "approved",
        usedInShot: {
          storyboardId: selectedStoryboardId,
          shotId: selectedShotId,
          ...(selectedShot?.scene_id ? { sceneId: selectedShot.scene_id } : {})
        }
      } as Partial<ImageItem>);

      useNotificationStore.getState().addNotification({
        type: "success",
        alert: true,
        dismissable: true,
        content: selectedShot
          ? `Updated ${formatShotLabel(selectedShot)} with canvas image.`
          : "Updated shot keyframe with canvas image."
      });

      onClose();
    } catch (err: unknown) {
      setError(getErrorMessage(err, "Could not update shot keyframe"));
    } finally {
      setSubmitting(false);
    }
  }, [
    selectedStoryboardId,
    selectedShotId,
    image.assetId,
    image.mediaKey,
    image.id,
    projectId,
    utils.storyboards.get,
    utils.storyboards.list,
    canvasStore,
    selectedShot,
    onClose
  ]);

  const canConfirm = Boolean(
    selectedStoryboardId &&
      selectedShotId &&
      !loadingBoard &&
      !submitting &&
      (image.assetId || image.mediaKey)
  );

  return (
    <Dialog
      open={open}
      onClose={submitting ? undefined : onClose}
      title="Use in shot"
      maxWidth="md"
      fullWidth
      onConfirm={() => {
        void handleConfirm();
      }}
      confirmText="Use in shot"
      cancelText="Cancel"
      isLoading={submitting}
      confirmDisabled={!canConfirm}
      cancelDisabled={submitting}
    >
      <FlexColumn gap={SPACING.lg} sx={{ pt: SPACING.xs }}>
        <FlexRow gap={SPACING.md} sx={{ alignItems: "flex-start" }}>
          <Box sx={{ flex: 1, minWidth: 0 }}>
            <SelectField
              label="Storyboard"
              value={selectedStoryboardId}
              onChange={handleStoryboardChange}
              options={storyboardOptions}
              disabled={
                submitting ||
                storyboardsQuery.isLoading ||
                storyboardOptions.length === 0
              }
              size="small"
            />
          </Box>
          <Box sx={{ flex: 1, minWidth: 0 }}>
            <SelectField
              label="Shot"
              value={selectedShotId}
              onChange={handleShotChange}
              options={shotOptions}
              disabled={
                submitting ||
                loadingBoard ||
                !selectedStoryboardId ||
                shotOptions.length === 0
              }
              size="small"
            />
          </Box>
        </FlexRow>

        {loadingBoard ? (
          <FlexRow
            align="center"
            justify="center"
            gap={SPACING.sm}
            sx={{ py: SPACING.xl }}
          >
            <LoadingSpinner size="small" />
            <Caption color="secondary">Loading storyboard shots…</Caption>
          </FlexRow>
        ) : (
          <FlexRow gap={SPACING.md} sx={{ alignItems: "stretch" }}>
            <FlexColumn gap={SPACING.xs} sx={{ flex: 1, minWidth: 0 }}>
              <Text size="small" weight={600} color="secondary">
                Before · Current keyframe
              </Text>
              <Box
                sx={{
                  aspectRatio: "16 / 9",
                  width: "100%",
                  borderRadius: BORDER_RADIUS.md,
                  overflow: "hidden",
                  border: `1px solid ${theme.vars.palette.divider}`,
                  bgcolor: theme.vars.palette.background.default,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center"
                }}
              >
                {selectedShot?.keyframe ? (
                  <ResponsiveImage
                    locator={selectedShot.keyframe}
                    alt="Current shot keyframe"
                    fit="cover"
                    sx={{ width: "100%", height: "100%" }}
                  />
                ) : (
                  <Caption color="secondary">No keyframe yet</Caption>
                )}
              </Box>
            </FlexColumn>

            <FlexColumn gap={SPACING.xs} sx={{ flex: 1, minWidth: 0 }}>
              <Text size="small" weight={600} color="primary">
                After · Canvas image
              </Text>
              <Box
                sx={{
                  aspectRatio: "16 / 9",
                  width: "100%",
                  borderRadius: BORDER_RADIUS.md,
                  overflow: "hidden",
                  border: `1px solid ${theme.vars.palette.primary.main}`,
                  bgcolor: theme.vars.palette.background.default,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center"
                }}
              >
                {image.assetId ? (
                  <ResponsiveImage
                    locator={assetLocator(image.assetId)}
                    alt={image.caption ?? "Selected canvas image"}
                    fit="cover"
                    sx={{ width: "100%", height: "100%" }}
                  />
                ) : localMediaUrl ? (
                  <ResponsiveImage
                    src={asResolvedMediaUrl(localMediaUrl) ?? ""}
                    alt={image.caption ?? "Selected canvas image"}
                    fit="cover"
                    sx={{ width: "100%", height: "100%" }}
                  />
                ) : (
                  <Caption color="secondary">Loading preview…</Caption>
                )}
              </Box>
            </FlexColumn>
          </FlexRow>
        )}

        <Caption color="secondary">
          The existing keyframe stays preserved in the shot&apos;s version history.
        </Caption>

        {error && (
          <Text size="small" color="error">
            {error}
          </Text>
        )}
      </FlexColumn>
    </Dialog>
  );
};

export default UseInShotDialog;
