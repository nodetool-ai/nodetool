/** @jsxImportSource @emotion/react */
/**
 * Inline Images card inside the Studio Make thread.
 *
 * Subscribes to `useGenerationActivityStore` for the batch of `generate_media`
 * request ids and renders a 4-column square grid with `MagicGenerationFill`
 * while generating and `ResponsiveImage` once assets arrive. Clicking a
 * finished image opens a full-size preview dialog with Download and Animate.
 */

import { useCallback, useMemo, useState } from "react";
import { useTheme } from "@mui/material/styles";
import DownloadRoundedIcon from "@mui/icons-material/DownloadRounded";
import MovieRoundedIcon from "@mui/icons-material/MovieRounded";
import RefreshRoundedIcon from "@mui/icons-material/RefreshRounded";
import {
  AlertBanner,
  BORDER_RADIUS,
  Box,
  Card,
  Dialog,
  EditorButton,
  FlexColumn,
  FlexRow,
  MagicGenerationFill,
  MOTION,
  ResponsiveImage,
  SPACING,
  StatusPill,
  Text
} from "../components/ui_primitives";
import {
  useGenerationActivityStore,
  type GenerationActivity
} from "../stores/GenerationActivityStore";
import { resolveMediaUri } from "../utils/resolveMediaUri";

export interface StudioImagesCardProps {
  title: string;
  requestIds: readonly string[];
  modelLabel: string;
  submitError?: string | null;
  onMakeMore: () => void;
  onAnimateImage?: (assetId: string, name: string) => void;
}

function triggerDownload(url: string, filename: string): void {
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.target = "_blank";
  document.body.appendChild(link);
  try {
    link.click();
  } finally {
    document.body.removeChild(link);
  }
}

export const StudioImagesCard = ({
  title,
  requestIds,
  modelLabel,
  submitError,
  onMakeMore,
  onAnimateImage
}: StudioImagesCardProps) => {
  const theme = useTheme();
  const generations = useGenerationActivityStore((state) => state.generations);
  const [previewIndex, setPreviewIndex] = useState<number | null>(null);
  const [downloading, setDownloading] = useState(false);

  const items = useMemo<
    Array<{ id: string; activity: GenerationActivity | undefined }>
  >(
    () => requestIds.map((id) => ({ id, activity: generations[id] })),
    [requestIds, generations]
  );

  const readyAssets = useMemo(
    () =>
      items
        .map((item, index) => ({
          index,
          assetId: item.activity?.assetIds[0] ?? null
        }))
        .filter((x): x is { index: number; assetId: string } => x.assetId !== null),
    [items]
  );

  const generatingCount = items.filter(
    (item) => !item.activity || item.activity.status === "generating"
  ).length;
  const failedItems = items.filter((item) => item.activity?.status === "failed");
  const allFailed = items.length > 0 && failedItems.length === items.length;
  const isRunning = !submitError && generatingCount > 0;

  const pillLabel =
    submitError || allFailed
      ? "Failed"
      : isRunning
        ? "Making pictures"
        : "Done";
  const pillTone =
    submitError || allFailed
      ? ("failed" as const)
      : isRunning
        ? ("rendering" as const)
        : ("done" as const);

  const firstError =
    submitError ??
    failedItems.find((item) => item.activity?.error)?.activity?.error ??
    null;

  const downloadAsset = useCallback(
    async (assetId: string, index: number) => {
      const resolved = await resolveMediaUri(`asset://${assetId}`);
      if (!resolved) return;
      const slug = title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "");
      triggerDownload(resolved, `${slug || "image"}-${index + 1}.png`);
    },
    [title]
  );

  const handleDownloadAll = useCallback(async () => {
    if (readyAssets.length === 0 || downloading) return;
    setDownloading(true);
    try {
      for (const item of readyAssets) {
        await downloadAsset(item.assetId, item.index);
      }
    } finally {
      setDownloading(false);
    }
  }, [downloadAsset, downloading, readyAssets]);

  const previewItem =
    previewIndex !== null ? items[previewIndex] ?? null : null;
  const previewAssetId = previewItem?.activity?.assetIds[0] ?? null;

  return (
    <>
      <Card
        variant="outlined"
        padding="none"
        sx={{
          borderRadius: BORDER_RADIUS.lg,
          backgroundColor: theme.vars.palette.background.paper,
          overflow: "hidden"
        }}
      >
        <FlexRow
          align="center"
          gap={SPACING.sm}
          sx={{ px: SPACING.md, pt: SPACING.md }}
        >
          <Text size="small" weight={600} truncate>
            {title}
          </Text>
          <Text
            size="smaller"
            color="secondary"
            sx={{ flex: 1, whiteSpace: "nowrap" }}
          >
            {requestIds.length} pictures · {modelLabel}
          </Text>
          <StatusPill tone={pillTone}>{pillLabel}</StatusPill>
        </FlexRow>

        <FlexColumn gap={SPACING.md} sx={{ p: SPACING.md }}>
          {firstError && <AlertBanner severity="error">{firstError}</AlertBanner>}

          <Box
            sx={{
              display: "grid",
              gridTemplateColumns: "repeat(4, minmax(0, 1fr))",
              gap: SPACING.sm,
              "@media (max-width: 560px)": {
                gridTemplateColumns: "repeat(2, minmax(0, 1fr))"
              }
            }}
          >
            {items.map(({ id, activity }, index) => {
              const assetId = activity?.assetIds[0] ?? null;
              const generating =
                !submitError && (!activity || activity.status === "generating");
              return (
                <Box
                  key={id}
                  component={assetId ? "button" : "div"}
                  type={assetId ? "button" : undefined}
                  aria-label={
                    assetId
                      ? `Inspect picture ${index + 1}`
                      : undefined
                  }
                  onClick={assetId ? () => setPreviewIndex(index) : undefined}
                  sx={[
                    {
                      position: "relative",
                      aspectRatio: "1 / 1",
                      p: 0,
                      borderRadius: BORDER_RADIUS.md,
                      backgroundColor: theme.vars.palette.action.hover,
                      border: assetId
                        ? "1px solid transparent"
                        : `1px dashed ${theme.vars.palette.divider}`,
                      overflow: "hidden",
                      cursor: assetId ? "pointer" : "default",
                      transition: `border-color ${MOTION.fast}`
                    },
                    Boolean(assetId) && {
                      "&:hover": {
                        borderColor: theme.vars.palette.primary.main
                      }
                    }
                  ]}
                >
                  {assetId ? (
                    <ResponsiveImage
                      locator={`asset://${assetId}`}
                      alt={`${title} picture ${index + 1}`}
                      sx={{ width: "100%", height: "100%", objectFit: "cover" }}
                    />
                  ) : null}
                  {generating && <MagicGenerationFill />}
                  <Box
                    component="span"
                    sx={{
                      position: "absolute",
                      left: 4,
                      bottom: 4,
                      px: 0.6,
                      borderRadius: BORDER_RADIUS.sm,
                      backgroundColor:
                        theme.vars.palette.c_scrim ??
                        theme.vars.palette.common.black,
                      color: theme.vars.palette.common.white,
                      fontFamily: "var(--font-mono)",
                      fontSize: theme.typography.caption.fontSize
                    }}
                  >
                    {index + 1}
                  </Box>
                </Box>
              );
            })}
          </Box>
        </FlexColumn>

        <FlexRow
          align="center"
          gap={SPACING.sm}
          wrap
          sx={{
            p: SPACING.md,
            borderTop: `1px solid ${theme.vars.palette.divider}`
          }}
        >
          <EditorButton
            size="small"
            variant="outlined"
            color="inherit"
            startIcon={<DownloadRoundedIcon />}
            disabled={readyAssets.length === 0 || downloading}
            loading={downloading}
            onClick={() => void handleDownloadAll()}
            sx={{
              borderColor: theme.vars.palette.divider,
              color: theme.vars.palette.text.primary
            }}
          >
            Download all
          </EditorButton>
          <EditorButton
            size="small"
            variant="outlined"
            color="inherit"
            startIcon={<RefreshRoundedIcon />}
            disabled={isRunning}
            onClick={onMakeMore}
            sx={{
              borderColor: theme.vars.palette.divider,
              color: theme.vars.palette.text.primary
            }}
          >
            Make 4 more
          </EditorButton>
          <Text size="smaller" color="secondary">
            Click a picture to preview or animate, or reply to change them.
          </Text>
        </FlexRow>
      </Card>

      <Dialog
        open={previewIndex !== null && previewAssetId !== null}
        onClose={() => setPreviewIndex(null)}
        title={
          previewIndex !== null
            ? `${title} — Picture ${previewIndex + 1}`
            : title
        }
        maxWidth="md"
        actions={
          previewIndex !== null && previewAssetId ? (
            <FlexRow gap={SPACING.sm} wrap>
              <EditorButton
                size="small"
                variant="outlined"
                startIcon={<DownloadRoundedIcon />}
                onClick={() => void downloadAsset(previewAssetId, previewIndex)}
              >
                Download
              </EditorButton>
              {onAnimateImage && (
                <EditorButton
                  size="small"
                  variant="contained"
                  startIcon={<MovieRoundedIcon />}
                  onClick={() => {
                    const id = previewAssetId;
                    const idx = previewIndex;
                    setPreviewIndex(null);
                    onAnimateImage(id, `${title} #${idx + 1}`);
                  }}
                >
                  Animate this picture
                </EditorButton>
              )}
            </FlexRow>
          ) : null
        }
      >
        {previewAssetId && (
          <Box
            sx={{
              display: "flex",
              justifyContent: "center",
              alignItems: "center",
              maxHeight: "70vh",
              overflow: "hidden",
              borderRadius: BORDER_RADIUS.md
            }}
          >
            <ResponsiveImage
              locator={`asset://${previewAssetId}`}
              alt={title}
              sx={{
                maxWidth: "100%",
                maxHeight: "70vh",
                objectFit: "contain",
                borderRadius: BORDER_RADIUS.md
              }}
            />
          </Box>
        )}
      </Dialog>
    </>
  );
};

export default StudioImagesCard;
