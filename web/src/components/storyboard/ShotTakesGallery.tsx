/**
 * ShotTakesGallery
 *
 * Compact single-strip takes browser for the active stage medium (`still` or
 * `clip`). Clicking a thumbnail makes it the current take (or opens fullscreen
 * when already current / read-only). Secondary per-take actions (View
 * fullscreen, Open as workflow when a generation record exists, Remove) sit
 * inside a single ⋮ menu on each thumbnail.
 */

import React, { memo, useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Theme } from "@mui/material/styles";
import type { ImageRef, RenderInputs, Shot, VideoRef } from "@nodetool-ai/protocol";
import AccountTreeOutlinedIcon from "@mui/icons-material/AccountTreeOutlined";
import CheckIcon from "@mui/icons-material/Check";
import DeleteOutlinedIcon from "@mui/icons-material/DeleteOutlined";
import FullscreenIcon from "@mui/icons-material/Fullscreen";
import MoreVertIcon from "@mui/icons-material/MoreVert";

import {
  Box,
  Caption,
  EditorMenu,
  FlexColumn,
  FlexRow,
  MenuItemPrimitive,
  ResponsiveImage,
  ToolbarIconButton,
  SPACING,
  getSpacingPx,
  selectableTileStyles
} from "../ui_primitives";
import { useInStudio } from "../../studio/StudioContext";
import { useOpenRenderAsWorkflow } from "./OpenRenderAsWorkflow";
import ShotMediaViewer from "./ShotMediaViewer";
import {
  sameMediaRef,
  useStoryboardStore
} from "../../stores/storyboard/StoryboardStore";
import { syncShotClipToTimeline } from "../../stores/storyboard/timelineSync";
import {
  useResolvedMedia,
  useResolvedMediaUris
} from "../../hooks/useResolvedMediaUri";
import { useVideoThumbnail } from "../../hooks/useVideoThumbnail";
import { asResolvedMediaUrl } from "../../utils/resolveMediaUri";

interface ShotTakesGalleryProps {
  boardId: string;
  shot: Shot;
  readOnly?: boolean;
  /** Shows only the takes strip matching the active stage tab. */
  activeMedium?: "still" | "clip";
}

const takeThumbSx = (selected: boolean) => (theme: Theme) => ({
  width: getSpacingPx(28),
  aspectRatio: "16 / 9",
  p: 0,
  overflow: "hidden",
  cursor: "pointer",
  bgcolor: "c_overlay_subtle",
  display: "grid",
  placeItems: "center",
  color: "text.secondary",
  "& img": {
    width: "100%",
    height: "100%",
    objectFit: "cover",
    display: "block"
  },
  ...selectableTileStyles(theme, { selected }),
  "&:disabled": {
    cursor: "default"
  }
});

const takeWrapSx = {
  position: "relative",
  display: "inline-flex"
} as const;

const takeMenuButtonSx = {
  position: "absolute",
  top: getSpacingPx(SPACING.micro),
  right: getSpacingPx(SPACING.micro),
  bgcolor: "c_scrim_soft",
  opacity: 0,
  ".take:hover &": { opacity: 1 },
  "&:focus-visible": { opacity: 1 },
  "&[aria-expanded='true']": { opacity: 1 },
  "@media (pointer: coarse)": { opacity: 1 }
} as const;

const takeRowLabelSx = { width: getSpacingPx(9), flexShrink: 0 } as const;

const versionKey = (ref: ImageRef | VideoRef, index: number): string =>
  ref.asset_id ?? ref.uri ?? String(index);

/** A clip take's poster frame, or its number while there is none. */
const ClipTakeThumb: React.FC<{ clip: VideoRef; index: number }> = ({
  clip,
  index
}) => {
  const { i18n } = useTranslation();
  const { url, thumbUrl } = useResolvedMedia(clip);
  const poster = asResolvedMediaUrl(useVideoThumbnail(thumbUrl, url));
  const number = new Intl.NumberFormat(
    i18n.resolvedLanguage ?? i18n.language
  ).format(index + 1);
  return poster ? (
    <ResponsiveImage
      src={poster}
      alt=""
      fit="cover"
      sx={{ width: "100%", height: "100%" }}
    />
  ) : (
    <span>{number}</span>
  );
};

interface TakeMenuProps {
  kind: "still" | "clip";
  index: number;
  formattedIndex: string;
  isCurrent: boolean;
  readOnly?: boolean;
  isGenerating: boolean;
  renderInputs?: RenderInputs;
  onUse: () => void;
  onFullscreen: () => void;
  onOpenAsWorkflow: (record: RenderInputs) => void;
  onRemove: () => void;
}

const TakeMenu: React.FC<TakeMenuProps> = ({
  kind,
  formattedIndex,
  isCurrent,
  readOnly,
  isGenerating,
  renderInputs,
  onUse,
  onFullscreen,
  onOpenAsWorkflow,
  onRemove
}) => {
  const { t } = useTranslation();
  const inStudio = useInStudio();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const hasWorkflowRecord = !inStudio && Boolean(renderInputs?.generation);

  return (
    <>
      <ToolbarIconButton
        icon={<MoreVertIcon fontSize="inherit" />}
        tooltip={t("i18n-cont-storyboard-04.storyboard.takesGallery.takeActions", {
          defaultValue: "Take actions"
        })}
        ariaLabel={t(
          "i18n-cont-storyboard-04.storyboard.takesGallery.takeActionsNumbered",
          {
            number: formattedIndex,
            defaultValue: "Take {{number}} actions"
          }
        )}
        aria-haspopup="menu"
        aria-expanded={anchor !== null}
        onClick={(event) => {
          event.stopPropagation();
          setAnchor(event.currentTarget);
        }}
        sx={takeMenuButtonSx}
      />
      <EditorMenu
        open={anchor !== null}
        anchorEl={anchor}
        onClose={() => setAnchor(null)}
        anchorOrigin={{ vertical: "bottom", horizontal: "right" }}
        transformOrigin={{ vertical: "top", horizontal: "right" }}
      >
        {!readOnly && !isCurrent && (
          <MenuItemPrimitive
            icon={<CheckIcon fontSize="small" />}
            label={t(
              "i18n-cont-storyboard-04.storyboard.takesGallery.setAsCurrent",
              { defaultValue: "Set as current" }
            )}
            onClick={() => {
              setAnchor(null);
              onUse();
            }}
          />
        )}
        <MenuItemPrimitive
          icon={<FullscreenIcon fontSize="small" />}
          label={t(
            "i18n-cont-storyboard-04.storyboard.takesGallery.viewFullscreen"
          )}
          onClick={() => {
            setAnchor(null);
            onFullscreen();
          }}
        />
        {hasWorkflowRecord && renderInputs && (
          <MenuItemPrimitive
            icon={<AccountTreeOutlinedIcon fontSize="small" />}
            label={t(
              "i18n-cont-storyboard-04.storyboard.takesGallery.openAsWorkflow",
              { defaultValue: "Open as workflow" }
            )}
            onClick={() => {
              setAnchor(null);
              onOpenAsWorkflow(renderInputs);
            }}
          />
        )}
        {!readOnly && (
          <MenuItemPrimitive
            color="error"
            dividerBefore
            icon={<DeleteOutlinedIcon fontSize="small" />}
            label={
              kind === "still"
                ? t("i18n-cont-storyboard-04.storyboard.takesGallery.removeStill")
                : t("i18n-cont-storyboard-04.storyboard.takesGallery.removeClip")
            }
            disabled={isGenerating}
            onClick={() => {
              setAnchor(null);
              onRemove();
            }}
          />
        )}
      </EditorMenu>
    </>
  );
};

const ShotTakesGalleryInner: React.FC<ShotTakesGalleryProps> = ({
  boardId,
  shot,
  readOnly,
  activeMedium
}) => {
  const { t, i18n } = useTranslation();
  const openRenderAsWorkflow = useOpenRenderAsWorkflow();
  const formatNumber = useCallback(
    (value: number) =>
      new Intl.NumberFormat(i18n.resolvedLanguage ?? i18n.language).format(
        value
      ),
    [i18n.language, i18n.resolvedLanguage]
  );
  // The take the fullscreen viewer shows; null when it is closed.
  const [viewerMedia, setViewerMedia] = useState<ImageRef | VideoRef | null>(
    null
  );
  const acceptKeyframeVersion = useStoryboardStore(
    (state) => state.acceptKeyframeVersion
  );
  const removeKeyframeVersion = useStoryboardStore(
    (state) => state.removeKeyframeVersion
  );
  const removeClipVersion = useStoryboardStore(
    (state) => state.removeClipVersion
  );
  const acceptClipVersion = useStoryboardStore(
    (state) => state.acceptClipVersion
  );

  const isGenerating =
    shot.status === "keyframe_generating" || shot.status === "clip_generating";

  const stills = useMemo(
    () => shot.keyframe_versions ?? (shot.keyframe ? [shot.keyframe] : []),
    [shot.keyframe_versions, shot.keyframe]
  );
  const clips = useMemo(
    () => shot.clip_versions ?? (shot.clip ? [shot.clip] : []),
    [shot.clip_versions, shot.clip]
  );
  const stillThumbSrcs = useResolvedMediaUris(stills);

  const { keyframe, clip: currentClip } = shot;
  const selectedStill = keyframe
    ? stills.findIndex((v) => sameMediaRef(v, keyframe))
    : -1;
  const selectedClip = currentClip
    ? clips.findIndex((v) => sameMediaRef(v, currentClip))
    : -1;

  const handleAcceptStill = useCallback(
    (index: number) => {
      acceptKeyframeVersion(boardId, shot.id, index);
    },
    [acceptKeyframeVersion, boardId, shot.id]
  );

  const handleUseClip = useCallback(
    (index: number) => {
      acceptClipVersion(boardId, shot.id, index);
      const assetId = clips[index]?.asset_id;
      if (assetId) {
        void syncShotClipToTimeline(boardId, shot.id, assetId);
      }
    },
    [acceptClipVersion, boardId, shot.id, clips]
  );

  const handlePreviewClip = useCallback(
    (index: number) => {
      const clip = clips[index];
      if (!clip) return;
      setViewerMedia(clip);
    },
    [clips]
  );

  const handleRemoveStill = useCallback(
    (index: number) => {
      removeKeyframeVersion(boardId, shot.id, index);
    },
    [removeKeyframeVersion, boardId, shot.id]
  );

  const handleRemoveClip = useCallback(
    (index: number) => {
      removeClipVersion(boardId, shot.id, index);
      const next = useStoryboardStore
        .getState()
        .boards[boardId]?.shots.find((s) => s.id === shot.id)?.clip;
      if (next?.asset_id && next.asset_id !== shot.clip?.asset_id) {
        void syncShotClipToTimeline(boardId, shot.id, next.asset_id);
      }
    },
    [removeClipVersion, boardId, shot.id, shot.clip?.asset_id]
  );

  const handleOpenWorkflow = useCallback(
    (record: RenderInputs) => {
      void openRenderAsWorkflow(record);
    },
    [openRenderAsWorkflow]
  );

  const handleCloseViewer = useCallback(() => setViewerMedia(null), []);

  const showStills = (!activeMedium || activeMedium === "still") && stills.length > 0;
  const showClips = (!activeMedium || activeMedium === "clip") && clips.length > 0;

  if (!showStills && !showClips) {
    return null;
  }

  return (
    <FlexColumn gap={SPACING.xs} className="takes">
      {showStills && (
        <FlexRow
          gap={SPACING.xs}
          align="center"
          wrap
          className="still-thumbs"
        >
          {!activeMedium && (
            <Caption color="secondary" sx={takeRowLabelSx}>
              {t("i18n-cont-storyboard-04.storyboard.takesGallery.stills")}
            </Caption>
          )}
          {stills.map((still, i) => {
            const isCurrent = i === selectedStill;
            const formatted = formatNumber(i + 1);
            return (
              <FlexRow
                key={versionKey(still, i)}
                className="take"
                align="center"
                gap={SPACING.micro}
              >
                <Box sx={takeWrapSx}>
                  <Box
                    component="button"
                    type="button"
                    aria-label={
                      isCurrent
                        ? t(
                            "i18n-cont-storyboard-04.storyboard.takesGallery.currentStill",
                            { number: formatted }
                          )
                        : readOnly
                          ? t(
                              "i18n-cont-storyboard-04.storyboard.takesGallery.previewStill",
                              { number: formatted }
                            )
                          : t(
                              "i18n-cont-storyboard-04.storyboard.takesGallery.useStill",
                              { number: formatted }
                            )
                    }
                    aria-current={isCurrent ? "true" : undefined}
                    onClick={() =>
                      readOnly || isCurrent
                        ? setViewerMedia(still)
                        : handleAcceptStill(i)
                    }
                    sx={takeThumbSx(isCurrent)}
                  >
                    {stillThumbSrcs[i] ? (
                      <ResponsiveImage
                        locator={still}
                        preferThumbnail
                        alt=""
                        fit="cover"
                        sx={{ width: "100%", height: "100%" }}
                      />
                    ) : (
                      <span>{formatted}</span>
                    )}
                  </Box>
                  <TakeMenu
                    kind="still"
                    index={i}
                    formattedIndex={formatted}
                    isCurrent={isCurrent}
                    readOnly={readOnly}
                    isGenerating={isGenerating}
                    renderInputs={still.render_inputs}
                    onUse={() => handleAcceptStill(i)}
                    onFullscreen={() => setViewerMedia(still)}
                    onOpenAsWorkflow={handleOpenWorkflow}
                    onRemove={() => handleRemoveStill(i)}
                  />
                </Box>
              </FlexRow>
            );
          })}
        </FlexRow>
      )}

      {showClips && (
        <FlexRow
          gap={SPACING.xs}
          align="center"
          wrap
          className="clip-thumbs"
        >
          {!activeMedium && (
            <Caption color="secondary" sx={takeRowLabelSx}>
              {t("i18n-cont-storyboard-04.storyboard.takesGallery.clips")}
            </Caption>
          )}
          {clips.map((clip, i) => {
            const isCurrent = i === selectedClip;
            const formatted = formatNumber(i + 1);
            return (
              <FlexRow
                key={versionKey(clip, i)}
                className="take"
                align="center"
                gap={SPACING.micro}
              >
                <Box sx={takeWrapSx}>
                  <Box
                    component="button"
                    type="button"
                    aria-label={
                      isCurrent
                        ? t(
                            "i18n-cont-storyboard-04.storyboard.takesGallery.currentClip",
                            { number: formatted }
                          )
                        : readOnly
                          ? t(
                              "i18n-cont-storyboard-04.storyboard.takesGallery.previewClip",
                              { number: formatted }
                            )
                          : t(
                              "i18n-cont-storyboard-04.storyboard.takesGallery.useClip",
                              { number: formatted }
                            )
                    }
                    aria-current={isCurrent ? "true" : undefined}
                    onClick={() =>
                      readOnly || isCurrent
                        ? handlePreviewClip(i)
                        : handleUseClip(i)
                    }
                    sx={takeThumbSx(isCurrent)}
                  >
                    <ClipTakeThumb clip={clip} index={i} />
                  </Box>
                  <TakeMenu
                    kind="clip"
                    index={i}
                    formattedIndex={formatted}
                    isCurrent={isCurrent}
                    readOnly={readOnly}
                    isGenerating={isGenerating}
                    renderInputs={clip.render_inputs}
                    onUse={() => handleUseClip(i)}
                    onFullscreen={() => setViewerMedia(clip)}
                    onOpenAsWorkflow={handleOpenWorkflow}
                    onRemove={() => handleRemoveClip(i)}
                  />
                </Box>
              </FlexRow>
            );
          })}
        </FlexRow>
      )}

      <ShotMediaViewer
        boardId={boardId}
        media={viewerMedia}
        readOnly={readOnly}
        onClose={handleCloseViewer}
      />
    </FlexColumn>
  );
};

export const ShotTakesGallery = memo(ShotTakesGalleryInner);
ShotTakesGallery.displayName = "ShotTakesGallery";

export default ShotTakesGallery;
