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
import type { Shot } from "@nodetool-ai/protocol";

import { useCreativeCanvas, useCreativeCanvasStoreApi } from "./CreativeCanvasStore";
import { useMediaUrl } from "./mediaStore";
import { placeInShot } from "./placeInShot";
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
import ErrorBanner from "../support/ErrorBanner";
import { trpc, trpcClient } from "../../trpc/client";
import { responseToBoard } from "@nodetool-ai/storyboard-editor/sync";
import {
  useCanvasStoryboardStore,
  useCreativeCanvasHost
} from "./creativeCanvasHost";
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

  const { storyboardStore } = useCreativeCanvasHost();
  const boards = useCanvasStoryboardStore((state) => state.boards);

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
    if (storyboardStore.getState().getBoard(selectedStoryboardId)) {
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
        const sbStore = storyboardStore.getState();
        const serverBoard = responseToBoard(res);
        sbStore.loadBoard(selectedStoryboardId, serverBoard);
        sbStore.setServerRevision(selectedStoryboardId, res.updatedAt, {
          ...serverBoard,
          id: selectedStoryboardId,
          updatedAt: 0
        });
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
  }, [open, selectedStoryboardId, storyboardStore]);

  const selectedBoard = useCanvasStoryboardStore((state) =>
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
      await placeInShot({
        storyboardId: selectedStoryboardId,
        shotId: selectedShotId,
        source: { kind: "image-item", item: image },
        projectId,
        canvasStore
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
    image,
    projectId,
    canvasStore,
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
              <FlexRow
                align="center"
                justify="center"
                sx={{
                  aspectRatio: "16 / 9",
                  width: "100%",
                  borderRadius: BORDER_RADIUS.md,
                  overflow: "hidden",
                  border: `1px solid ${theme.vars.palette.divider}`,
                  bgcolor: theme.vars.palette.background.default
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
              </FlexRow>
            </FlexColumn>

            <FlexColumn gap={SPACING.xs} sx={{ flex: 1, minWidth: 0 }}>
              <Text size="small" weight={600} color="primary">
                After · Canvas image
              </Text>
              <FlexRow
                align="center"
                justify="center"
                sx={{
                  aspectRatio: "16 / 9",
                  width: "100%",
                  borderRadius: BORDER_RADIUS.md,
                  overflow: "hidden",
                  border: `1px solid ${theme.vars.palette.primary.main}`,
                  bgcolor: theme.vars.palette.background.default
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
              </FlexRow>
            </FlexColumn>
          </FlexRow>
        )}

        <Caption color="secondary">
          The existing keyframe stays preserved in the shot&apos;s version history.
        </Caption>

        {error && (
          <ErrorBanner
            report={{
              source: "operation-failure",
              summary: "Failed to place canvas image into storyboard shot",
              errorText: error
            }}
          >
            {error}
          </ErrorBanner>
        )}
      </FlexColumn>
    </Dialog>
  );
};

export default UseInShotDialog;
