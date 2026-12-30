/** @jsxImportSource @emotion/react */
/**
 * ClipVersionHistory
 *
 * Take history (P0 AI Video, PRD § 8.10) for a generated clip: a strip of
 * thumbnails, one per successful take (newest first), with the active one
 * marked. Clicking a tile previews the take without changing the document.
 * Applying a take is an explicit action. Both generation paths append a
 * `ClipVersion` on success, so this works for direct-gen and workflow-bound
 * clips alike.
 *
 * Hovering a tile reveals a rename and a delete affordance. Delete is
 * disabled — with a tooltip, not a silent no-op — on the active take: the
 * store's `deleteTake` refuses it the same way (select a different take
 * first), which keeps a clip from ending up with an active asset and no
 * take record for it.
 */

import React, { memo, useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { css } from "@emotion/react";
import { useTheme } from "@mui/material/styles";
import type { Theme } from "@mui/material/styles";
import CheckIcon from "@mui/icons-material/Check";
import GraphicEqIcon from "@mui/icons-material/GraphicEq";
import HistoryOutlinedIcon from "@mui/icons-material/HistoryOutlined";
import EditOutlinedIcon from "@mui/icons-material/EditOutlined";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutline";
import PlayArrowIcon from "@mui/icons-material/PlayArrow";

import { activeTakeIdOf } from "@nodetool-ai/timeline";
import type { ClipVersion, TimelineClip } from "@nodetool-ai/timeline";
import { useTimelineStore } from "../../TimelineStore";
import { useTimelineUIStore } from "../../TimelineUIStore";
import { useNotificationStore } from "../../../../stores/NotificationStore";
import { findClipById } from "@nodetool-ai/timeline-editor/stores/clipLookup";
import { useAssetStore } from "../../../../stores/AssetStore";
import { getAssetUrl } from "../../../../utils/assetHelpers";
import { relativeTime } from "../../../../utils/formatDateAndTime";
import {
  Caption,
  CollapsibleSection,
  Tooltip,
  ToolbarIconButton,
  TextInput,
  BORDER_RADIUS,
  MOTION,
  SPACING,
  getSpacingPx,
  ICON_SIZE
} from "../../../../components/ui_primitives";
import { InspectorSectionTitle } from "@nodetool-ai/timeline-editor/inspector";
import { usePersistedFold } from "@nodetool-ai/timeline-editor/components/Inspector/usePersistedFold";

function translateTakeError(error: string, t: ReturnType<typeof useTranslation>["t"]): string {
  if (error.startsWith('Clip "') && error.includes('" is locked.')) {
    return t("pass3_27.clipVersionHistory.clipLocked", { name: error.split('"')[1] });
  }
  if (error.startsWith('The track containing "')) {
    return t("pass3_27.clipVersionHistory.trackLocked", { name: error.split('"')[1] });
  }
  if (error.startsWith("Clip ") && error.endsWith(" not found")) {
    return t("pass3_27.clipVersionHistory.clipNotFound", { id: error.slice(5, -10) });
  }
  if (error.includes("is a 3D clip")) return t("pass3_27.clipVersionHistory.unsupported3d");
  if (error.startsWith("No take ")) return t("pass3_27.clipVersionHistory.takeNotFound");
  if (error.includes("did not finish successfully")) return t("pass3_27.clipVersionHistory.takeFailed");
  if (error.includes("shorter than the current")) return t("pass3_27.clipVersionHistory.takeTooShort");
  if (error.startsWith("Choose Keep cut")) return t("pass3_27.clipVersionHistory.extendTakeChoice");
  if (error.includes("cannot be applied")) return t("pass3_27.clipVersionHistory.takeCannotApply");
  if (error.startsWith("Cannot delete the only take")) return t("pass3_27.clipVersionHistory.onlyTakeDelete");
  if (error.startsWith("Cannot delete the active take")) return t("pass3_27.clipVersionHistory.activeTakeDelete");
  return error;
}

const TILE_PX = 56;

const stripStyles = (theme: Theme) =>
  css({
    display: "flex",
    gap: getSpacingPx(SPACING.sm),
    padding: theme.spacing(1),
    overflowX: "auto",
    overflowY: "hidden",
    // Keep the scrollbar quiet on the dark panel.
    scrollbarWidth: "thin"
  });

const tileWrapperStyles = css({
  position: "relative",
  flex: "0 0 auto",
  width: TILE_PX,
  height: TILE_PX,
  "&:hover .take-actions, &:focus-within .take-actions": {
    opacity: 1,
    pointerEvents: "auto"
  }
});

const tileStyles = (theme: Theme, active: boolean, interactive: boolean) =>
  css({
    position: "relative",
    width: "100%",
    height: "100%",
    padding: 0,
    borderRadius: BORDER_RADIUS.sm,
    overflow: "hidden",
    backgroundColor: theme.vars.palette.background.default,
    backgroundSize: "cover",
    backgroundPosition: "center",
    border: `1px solid ${
      active ? theme.vars.palette.primary.main : theme.vars.palette.divider
    }`,
    boxShadow: active
      ? `0 0 0 1px ${theme.vars.palette.primary.main}`
      : "none",
    cursor: interactive ? "pointer" : "default",
    transition: `${MOTION.border}, ${MOTION.shadow}`,
    outline: "none",
    "&:hover": interactive
      ? { borderColor: theme.vars.palette.primary.main }
      : undefined,
    "&:focus-visible": {
      borderColor: theme.vars.palette.primary.main,
      boxShadow: `0 0 0 2px ${theme.vars.palette.primary.main}`
    }
  });

const tileMediaStyles = css({
  width: "100%",
  height: "100%",
  objectFit: "cover",
  display: "block"
});

const iconTileStyles = (theme: Theme) =>
  css({
    width: "100%",
    height: "100%",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    color: theme.vars.palette.text.disabled
  });

const activeBadgeStyles = (theme: Theme) =>
  css({
    position: "absolute",
    top: 2,
    right: 2,
    width: 14,
    height: 14,
    borderRadius: BORDER_RADIUS.circle,
    backgroundColor: theme.vars.palette.primary.main,
    color: theme.vars.palette.primary.contrastText,
    display: "flex",
    alignItems: "center",
    justifyContent: "center"
  });

const takeActionsStyles = css({
  position: "absolute",
  bottom: 2,
  left: 2,
  right: 2,
  display: "flex",
  justifyContent: "space-between",
  gap: 2,
  opacity: 0,
  pointerEvents: "none",
  transition: MOTION.opacity
});

const actionIconSx = {
  width: 18,
  height: 18,
  padding: 0,
  "& .MuiSvgIcon-root": { fontSize: ICON_SIZE.xs }
} as const;

const renameRowStyles = (theme: Theme) =>
  css({
    display: "flex",
    alignItems: "center",
    gap: getSpacingPx(SPACING.sm),
    padding: theme.spacing(0, 1, 1)
  });

interface VersionTileProps {
  version: ClipVersion;
  active: boolean;
  index: number;
  total: number;
  mediaType: TimelineClip["mediaType"];
  interactive: boolean;
  auditioned: boolean;
  onPreview: (versionId: string | null) => void;
  onUseTake: (versionId: string) => void;
  onRename: (versionId: string) => void;
  onDelete: (versionId: string) => void;
}

const VersionTile: React.FC<VersionTileProps> = memo(
  ({
    version,
    active,
    index,
    total,
    mediaType,
    interactive,
    auditioned,
    onPreview,
    onUseTake,
    onRename,
    onDelete
  }) => {
    const { t } = useTranslation();
    const theme = useTheme();
    const getAsset = useAssetStore((s) => s.get);
    const [url, setUrl] = useState<string | undefined>(undefined);

    useEffect(() => {
      let cancelled = false;
      setUrl(undefined);
      getAsset(version.assetId)
        .then((asset) => {
          if (!cancelled) setUrl(getAssetUrl(asset) ?? undefined);
        })
        .catch(() => {
          if (!cancelled) setUrl(undefined);
        });
      return () => {
        cancelled = true;
      };
    }, [version.assetId, getAsset]);

    // Newest first → label by recency ("Latest", then "2 ago", "3 ago"…),
    // unless the take has been given a display label.
    const ordinal = index === 0 ? t("pass3_27.clipVersionHistory.latest") : `#${total - index}`;
    const displayName = version.label?.trim() ? version.label : ordinal;
    const when = relativeTime(version.createdAt);
    const tooltip = active
      ? t("pass3_27.clipVersionHistory.currentTooltip", { name: displayName, when })
      : t("pass3_27.clipVersionHistory.versionTooltip", { name: displayName, when });
    const previewLabel = t(active ? "pass3_27.clipVersionHistory.previewOriginal" : "pass3_27.clipVersionHistory.previewCandidate");

    const isImage = mediaType === "image" || mediaType === "overlay";
    const isVideo = mediaType === "video";
    const isAudio = mediaType === "audio";

    const handleClick = useCallback(() => {
      onPreview(active ? null : version.id);
    }, [active, onPreview, version.id]);

    const handleRenameClick = useCallback(
      (e: React.MouseEvent) => {
        e.stopPropagation();
        onRename(version.id);
      },
      [onRename, version.id]
    );

    const handleDeleteClick = useCallback(
      (e: React.MouseEvent) => {
        e.stopPropagation();
        onDelete(version.id);
      },
      [onDelete, version.id]
    );

    return (
      <div css={tileWrapperStyles}>
        <Tooltip title={tooltip}>
          <button
            type="button"
            css={tileStyles(theme, active || auditioned, true)}
            style={
              isImage && url ? { backgroundImage: `url(${url})` } : undefined
            }
            onClick={handleClick}
            aria-label={t("pass3_27.clipVersionHistory.previewAria", { tooltip, target: previewLabel })}
            aria-current={active}
            aria-pressed={auditioned}
          >
            {isVideo && url && (
              <video
                css={tileMediaStyles}
                src={`${url}#t=0.1`}
                muted
                playsInline
                preload="metadata"
                // A still for the tile; the button around it carries the name.
                aria-hidden
              />
            )}
            {isAudio && (
              <span css={iconTileStyles(theme)}>
                <GraphicEqIcon fontSize="small" />
              </span>
            )}
            {auditioned && (
              <span css={activeBadgeStyles(theme)} aria-hidden>
                <CheckIcon sx={{ fontSize: 10 }} />
              </span>
            )}
          </button>
        </Tooltip>
        {interactive && (
          <div className="take-actions" css={takeActionsStyles}>
            <ToolbarIconButton
              icon={<PlayArrowIcon />}
              tooltip={previewLabel}
              onClick={(e) => {
                e.stopPropagation();
                onPreview(active ? null : version.id);
              }}
              aria-label={previewLabel}
              sx={actionIconSx}
            />
            {!active && (
              <ToolbarIconButton
                icon={<CheckIcon />}
                tooltip={t("pass3_27.clipVersionHistory.useTake", { name: displayName })}
                onClick={(e) => {
                  e.stopPropagation();
                  onUseTake(version.id);
                }}
                aria-label={t("pass3_27.clipVersionHistory.useTake", { name: displayName })}
                sx={actionIconSx}
              />
            )}
            <ToolbarIconButton
              icon={<EditOutlinedIcon />}
              tooltip={t("pass3_27.clipVersionHistory.rename", { name: displayName })}
              aria-label={t("pass3_27.clipVersionHistory.rename", { name: displayName })}
              onClick={handleRenameClick}
              sx={actionIconSx}
            />
            <ToolbarIconButton
              icon={<DeleteOutlineIcon />}
              tooltip={
                active
                  ? t("pass3_27.clipVersionHistory.activeDeleteHelp")
                  : t("pass3_27.clipVersionHistory.delete", { name: displayName })
              }
              aria-label={t("pass3_27.clipVersionHistory.delete", { name: displayName })}
              disabled={active}
              onClick={handleDeleteClick}
              sx={actionIconSx}
            />
          </div>
        )}
      </div>
    );
  }
);
VersionTile.displayName = "VersionTile";

interface ClipVersionHistoryProps {
  clipId: string;
}

export const ClipVersionHistory: React.FC<ClipVersionHistoryProps> = memo(
  ({ clipId }) => {
    const { t } = useTranslation();
    const theme = useTheme();
    const clip = useTimelineStore((s) => findClipById(s.clips, clipId));
    const trackLocked = useTimelineStore(
      (s) => s.tracks.find((t) => t.id === clip?.trackId)?.locked === true
    );
    const applyTake = useTimelineStore((s) => s.applyTake);
    const audition = useTimelineUIStore((s) => s.audition);
    const setAudition = useTimelineUIStore((s) => s.setAudition);
    const renameTake = useTimelineStore((s) => s.renameTake);
    const deleteTake = useTimelineStore((s) => s.deleteTake);
    const addNotification = useNotificationStore((s) => s.addNotification);
    const [open, setOpen] = usePersistedFold("version-history", true);

    const [editingVersionId, setEditingVersionId] = useState<string | null>(
      null
    );
    const [draftLabel, setDraftLabel] = useState("");

    const handleUseTake = useCallback(
      (versionId: string) => {
        const error = applyTake(clipId, versionId);
        if (error) {
          addNotification({ type: "error", alert: true, content: translateTakeError(error, t) });
          return;
        }
        setAudition(null);
      },
      [applyTake, clipId, setAudition, addNotification, t]
    );

    const handlePreview = useCallback(
      (versionId: string | null) => {
        setAudition(
          versionId === null ? null : { clipId, takeId: versionId }
        );
      },
      [clipId, setAudition]
    );

    const startRename = useCallback(
      (versionId: string) => {
        const version = clip?.versions?.find((v) => v.id === versionId);
        setEditingVersionId(versionId);
        setDraftLabel(version?.label ?? "");
      },
      [clip]
    );

    const commitRename = useCallback(() => {
      if (editingVersionId) {
        renameTake(clipId, editingVersionId, draftLabel.trim());
      }
      setEditingVersionId(null);
    }, [editingVersionId, draftLabel, renameTake, clipId]);

    const cancelRename = useCallback(() => setEditingVersionId(null), []);

    const handleDelete = useCallback(
      (versionId: string) => {
        const error = deleteTake(clipId, versionId);
        if (error) {
          addNotification({ type: "error", alert: true, content: translateTakeError(error, t) });
        }
      },
      [deleteTake, clipId, addNotification, t]
    );

    if (!clip) return null;

    // Only successful generations carry a usable asset to swap to. Newest first.
    const successVersions = (clip.versions ?? [])
      .filter((v) => v.status === "success")
      .slice()
      .reverse();

    if (successVersions.length === 0) return null;

    const interactive = !clip.locked && !trackLocked;
    const editingVersion = editingVersionId
      ? successVersions.find((v) => v.id === editingVersionId)
      : undefined;

    return (
      <CollapsibleSection
        title={
          <InspectorSectionTitle
            title={t("pass3_27.clipVersionHistory.title", { count: successVersions.length })}
            icon={<HistoryOutlinedIcon />}
          />
        }
        open={open}
        onToggle={setOpen}
      >
        {clip.locked && (
          <Caption color="secondary" sx={{ px: SPACING.xs, pt: SPACING.micro }}>
            {t("pass3_27.clipVersionHistory.unlockClip")}
          </Caption>
        )}
        <div css={stripStyles(theme)}>
          {successVersions.map((version, index) => (
            <VersionTile
              key={version.id}
              version={version}
              active={version.id === activeTakeIdOf(clip)}
              auditioned={
                audition?.clipId === clipId && audition.takeId === version.id
              }
              index={index}
              total={successVersions.length}
              mediaType={clip.mediaType}
              interactive={interactive}
              onPreview={handlePreview}
              onUseTake={handleUseTake}
              onRename={startRename}
              onDelete={handleDelete}
            />
          ))}
        </div>
        {editingVersion && (
          <div css={renameRowStyles(theme)}>
            <TextInput
              label={t("pass3_27.clipVersionHistory.takeLabel")}
              placeholder={t("pass3_27.clipVersionHistory.takeLabelPlaceholder")}
              hideLabel
              compact
              autoFocus
              value={draftLabel}
              onChange={(e) => setDraftLabel(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") commitRename();
                if (e.key === "Escape") cancelRename();
              }}
              onBlur={commitRename}
            />
          </div>
        )}
      </CollapsibleSection>
    );
  }
);

ClipVersionHistory.displayName = "ClipVersionHistory";
