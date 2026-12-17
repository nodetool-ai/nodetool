/** @jsxImportSource @emotion/react */
import { css } from "@emotion/react";
import React, { memo, useMemo, useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import ImageIcon from "@mui/icons-material/Image";
import VideoFileIcon from "@mui/icons-material/VideoFile";
import AudioFileIcon from "@mui/icons-material/AudioFile";
import TextSnippetIcon from "@mui/icons-material/TextSnippet";
import PictureAsPdfIcon from "@mui/icons-material/PictureAsPdf";
import DataObjectIcon from "@mui/icons-material/DataObject";
import TableChartIcon from "@mui/icons-material/TableChart";
import InsertDriveFileIcon from "@mui/icons-material/InsertDriveFile";
import { Asset } from "../../stores/ApiTypes";
import {
  DeleteButton,
  FavoriteButton,
  HoverVideoPreview,
  Text,
  MOTION,
  BORDER_RADIUS,
  FONT_WEIGHT,
  SHADOW,
  SPACING,
  getSpacingPx,
  Z_INDEX,
  focusRing,
  reducedMotion,
  selectedTileStyles
} from "../ui_primitives";
import { secondsToHMS } from "../../utils/formatDateAndTime";
import { formatFileSize } from "../../utils/formatUtils";
import { useSettingsStore } from "../../stores/SettingsStore";
import { useAssetActions } from "./useAssetActions";
import AssetFileStatus from "./AssetFileStatus";
import { useSetAssetFavorite } from "../../serverState/useAssetFavorite";
import { useActivateOnKey } from "../../hooks/useActivateOnKey";
import {
  useAudioThumbnail,
  useVideoThumbnail
} from "../../hooks/useVideoThumbnail";
import { useImageThumbnail } from "../../hooks/useImageThumbnail";
import { isCoarsePointer } from "../../utils/isCoarsePointer";
import { asResolvedMediaUrl } from "../../utils/resolveMediaUri";
import { useTheme } from "@mui/material/styles";
import type { Theme } from "@mui/material/styles";


const styles = (theme: Theme) =>
  css({
    "&": {
      position: "relative",
      display: "flex",
      flexDirection: "column",
      gap: getSpacingPx(SPACING.xs),
      overflow: "hidden",
      width: "100%",
      height: "100%",
      cursor: "grab",
      minHeight: "30px",
      // Without this a phone waits for a second tap before dispatching the
      // first click, and double-tap zooms the panel instead of opening.
      touchAction: "manipulation",
      borderRadius: BORDER_RADIUS.md,
      boxSizing: "border-box",
      WebkitBoxSizing: "border-box",
      MozBoxSizing: "border-box"
    },
    "&:focus-visible": focusRing(theme, 2),
    ".asset": {
      position: "relative",
      width: "100%",
      // A border-box square: with the old zero-height padding square the 1px
      // border made the tile 2px taller than its cell, which clipped the
      // bottom border.
      aspectRatio: "1 / 1",
      boxSizing: "border-box",
      top: 0,
      bottom: 0,
      background: `linear-gradient(180deg, rgb(${theme.vars.palette.common.whiteChannel} / 0.045) 0%, rgb(${theme.vars.palette.common.blackChannel} / 0.18) 100%), ${theme.vars.palette.background.paper}`,
      borderRadius: BORDER_RADIUS.md,
      overflow: "hidden",
      contain: "layout style paint",
      border: `1px solid ${theme.vars.palette.divider}`,
      boxShadow: "none",
      transition: `${MOTION.shadow}, ${MOTION.border}`,
      ...reducedMotion({ transition: MOTION.none })
    },
    "&.selected .asset": selectedTileStyles(theme),
    ".asset-top-bar": {
      position: "absolute",
      top: getSpacingPx(SPACING.xs),
      left: getSpacingPx(SPACING.xs),
      right: getSpacingPx(SPACING.xs),
      zIndex: Z_INDEX.raised,
      display: "flex",
      alignItems: "flex-start",
      justifyContent: "space-between",
      gap: getSpacingPx(SPACING.xs),
      pointerEvents: "none"
    },
    ".asset-top-left": {
      display: "flex",
      flexDirection: "column",
      alignItems: "flex-start",
      minWidth: 0,
      flex: "1 1 auto",
      pointerEvents: "none"
    },
    ".asset-top-right": {
      display: "flex",
      alignItems: "center",
      gap: getSpacingPx(SPACING.xs),
      flexShrink: 0,
      pointerEvents: "none"
    },
    ".asset-selection-badge": {
      width: "1.5em",
      height: "1.5em",
      flexShrink: 0,
      borderRadius: BORDER_RADIUS.circle,
      backgroundColor: theme.vars.palette.primary.main,
      backgroundImage:
        "url(\"data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='white'><path d='M9 16.17 4.83 12l-1.41 1.41L9 19 21 7l-1.41-1.41z'/></svg>\")",
      backgroundSize: "70% 70%",
      backgroundPosition: "center",
      backgroundRepeat: "no-repeat",
      border: `1px solid rgb(${theme.vars.palette.common.whiteChannel} / 0.35)`,
      boxShadow: SHADOW(theme).sm,
      pointerEvents: "none"
    },
    ".asset::after": {
      content: '""',
      position: "absolute",
      inset: 0,
      pointerEvents: "none",
      background: `linear-gradient(180deg, ${theme.vars.palette.c_overlay}, transparent 32%)`,
      opacity: 0,
      transition: `${MOTION.background}, ${MOTION.opacity}`,
      ...reducedMotion({ transition: MOTION.none })
    },
    ".asset .image, .asset .image-aspect-ratio": {
      position: "absolute",
      top: 0,
      width: "100%",
      height: "100%",
      backgroundSize: "cover",
      backgroundPosition: "center",
      backgroundRepeat: "no-repeat",
      transition: `opacity ${MOTION.slow}, transform ${MOTION.slow}`
    },
    ".asset .image-aspect-ratio": {
      opacity: 0,
      backgroundSize: "contain",
      backgroundColor: theme.vars.palette.background.paper,
      willChange: "opacity"
    },
    "&:not(.selected):hover .asset::after": {
      backgroundColor: theme.vars.palette.action.hover
    },
    "&:hover .asset .image": {
      opacity: 1,
      transform: "scale(1.02)"
    },
    "&:hover .asset .image-aspect-ratio": {
      opacity: 1,
      transform: "scale(1.02)"
    },
    "& svg.placeholder": {
      position: "absolute",
      top: "50%",
      left: "50%",
      transform: "translate(-50%, -50%)",
      zIndex: Z_INDEX.base,
      color: theme.vars.palette.grey[400],
      opacity: 0.6,
      fontSize: "2.5em"
    },
    p: {
      fontSize: theme.fontSizeSmaller,
      color: theme.vars.palette.grey[0],
      lineHeight: "0.95em",
      margin: `${getSpacingPx(SPACING.micro)} 0 ${getSpacingPx(SPACING.xs)} ${getSpacingPx(SPACING.micro)}`
    },
    ".asset-file-stats, .asset-caption, .asset .asset-favorite": {
      opacity: 0,
      transition: MOTION.opacity,
      ...reducedMotion({ transition: MOTION.none })
    },
    "&.audio .asset-caption, &:hover .asset-file-stats, &:hover .asset-caption, &:hover .asset::after, &:focus-visible .asset-file-stats, &:focus-visible .asset-caption, &:focus-visible .asset::after, &:hover .asset .asset-favorite, &:focus-within .asset .asset-favorite, .asset .asset-favorite.is-favorite":
      {
        opacity: 1
      },
    ".asset-file-stats": {
      display: "flex",
      flexDirection: "column",
      alignItems: "flex-start",
      maxWidth: "100%",
      borderRadius: BORDER_RADIUS.xs,
      overflow: "hidden",
      backgroundColor: theme.vars.palette.c_scrim,
      backdropFilter: "blur(4px)",
      boxShadow: SHADOW(theme).sm,
      pointerEvents: "none"
    },
    ".info": {
      pointerEvents: "none",
      fontSize: theme.fontSizeSmaller,
      fontWeight: FONT_WEIGHT.normal,
      letterSpacing: "0.02em",
      color: theme.vars.palette.common.white,
      margin: "0",
      padding: `${getSpacingPx(SPACING.micro)} ${getSpacingPx(SPACING.sm)}`,
      lineHeight: 1.25,
      wordBreak: "break-word",
      width: "fit-content"
    },
    ".asset-caption": {
      position: "absolute",
      left: 0,
      right: 0,
      bottom: 0,
      zIndex: Z_INDEX.raised,
      pointerEvents: "none",
      // Leaves room for the star in the bottom-right corner.
      padding: `${getSpacingPx(SPACING.xl)} ${getSpacingPx(SPACING.xxxl)} ${getSpacingPx(SPACING.sm)} ${getSpacingPx(SPACING.sm)}`,
      background: `linear-gradient(0deg, ${theme.vars.palette.c_scrim}, transparent)`
    },
    ".name": {
      position: "relative",
      margin: 0,
      width: "100%",
      height: "auto",
      // Clamp to two lines so near-identical names (inpaint-result.png vs
      // inpaint-result-1.png) keep their distinguishing tail instead of being
      // cut to "inpaint-r…" on a single line.
      display: "-webkit-box",
      WebkitLineClamp: 2,
      WebkitBoxOrient: "vertical",
      overflow: "hidden",
      wordBreak: "break-word",
      backgroundColor: "transparent",
      textAlign: "left",
      fontSize: theme.fontSizeSmall,
      fontWeight: FONT_WEIGHT.medium,
      lineHeight: "1.25em",
      // Fixed light text: the scrim is dark in both schemes.
      color: theme.vars.palette.common.white
    },
    ".name.large": {
      fontSize: theme.fontSizeSmall,
      lineHeight: "1.25em",
      marginTop: 0
    },
    ".meta": {
      position: "relative",
      margin: `${getSpacingPx(SPACING.micro)} 0 0`,
      width: "100%",
      textAlign: "left",
      fontSize: theme.fontSizeSmaller,
      fontFamily: theme.fontFamily2,
      lineHeight: "1.2em",
      color: `rgb(${theme.vars.palette.common.whiteChannel} / 0.7)`,
      overflow: "hidden",
      textOverflow: "ellipsis",
      whiteSpace: "nowrap"
    },
    ".filetype": {
      borderTop: "none !important"
    },
    ".filesize": {
      // Fixed light text: the scrim is dark in both schemes.
      color: theme.vars.palette.common.white,
      fontSize: theme.fontSizeSmaller,
      fontWeight: FONT_WEIGHT.normal
    },
    "img, video:not(.hover-video-preview)": {
      position: "absolute",
      top: "50% !important",
      left: "50% !important",
      width: "100%",
      height: "auto",
      maxHeight: "unset",
      transform: "translate(-50%, -50%)",
      objectFit: "cover"
    },
    "&.text": {
      minHeight: "80px"
    },
    ".MuiButtonGroup-root": {
      position: "absolute",
      top: 0,
      right: 0
    },
    ".asset-item-actions button": {
      zIndex: Z_INDEX.dropdown,
      border: 0,
      minWidth: 0,
      minHeight: 0,
      width: "2em",
      height: "2em",
      margin: getSpacingPx(SPACING.micro),
      padding: `0 ${getSpacingPx(SPACING.micro)}`,
      borderRadius: "0 !important",
      backgroundColor: "transparent"
    },
    ".asset-file-status": {
      maxWidth: "100%",
      pointerEvents: "auto"
    },
    ".asset-favorite": {
      position: "absolute",
      bottom: getSpacingPx(SPACING.xs),
      right: getSpacingPx(SPACING.xs),
      zIndex: Z_INDEX.raised,
      borderRadius: BORDER_RADIUS.circle,
      backgroundColor: `rgb(${theme.vars.palette.common.blackChannel} / 0.56)`,
      backdropFilter: "blur(4px)",
      "&:not(.is-favorite)": {
        color: theme.vars.palette.common.white
      },
      "&:hover": {
        backgroundColor: `rgb(${theme.vars.palette.common.blackChannel} / 0.78)`
      }
    },
    ".asset-delete-overlay": {
      display: "inline-flex",
      alignItems: "center",
      pointerEvents: "none"
    },
    ".asset-delete": {
      pointerEvents: "none",
      opacity: 0,
      transition: `${MOTION.opacity}, ${MOTION.background}`
    },
    "&.selected:hover .asset-delete, &.selected:focus-within .asset-delete": {
      pointerEvents: "auto",
      opacity: 1
    },
    // A phone keeps :hover on the tile it last tapped, which would leave the
    // delete and star buttons live over the thumbnail, so the next tap acts
    // instead of opening. Touch deletes and stars through the long-press
    // context menu, and a starred tile keeps the star as a marker.
    "@media (pointer: coarse)": {
      ".asset-delete-overlay": {
        display: "none"
      },
      ".asset-favorite": {
        pointerEvents: "none"
      },
      ".asset-favorite:not(.is-favorite)": {
        display: "none"
      }
    },
    "&.image": {
      background: "transparent",
      backgroundRepeat: "no-repeat",
      backgroundSize: "cover",
      overflow: "hidden"
    },
    "&.image img": {
      backgroundColor: theme.vars.palette.background.paper,
      width: "100%",
      height: "auto",
      fontSize: theme.fontSizeSmaller
    },
    "&.svg .asset .image, &.svg .asset .image-aspect-ratio": {
      backgroundSize: "contain",
      backgroundColor: theme.vars.palette.background.paper
    },
    "&.audio .asset .image.audio-waveform": {
      backgroundSize: "contain",
      backgroundColor: theme.vars.palette.common.black,
      "&::after": {
        content: '""',
        position: "absolute",
        top: "50%",
        left: getSpacingPx(SPACING.md),
        right: getSpacingPx(SPACING.md),
        height: "1px",
        transform: "translateY(-50%)",
        backgroundColor: `rgb(${theme.vars.palette.primary.mainChannel} / 0.5)`,
        pointerEvents: "none"
      }
    },
    // ITEM
    "&:after": {
      content: '""',
      position: "absolute",
      pointerEvents: "none",
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      zIndex: Z_INDEX.overlay
    },
    // ASSET MISSING
    ".asset-missing": {
      position: "absolute",
      zIndex: Z_INDEX.overlay,
      top: "50%",
      left: "50%",
      transform: "translate(-50%, -50%)",
      padding: getSpacingPx(SPACING.xxxl),
      textAlign: "center",
      lineHeight: "1.1em",
      fontSize: theme.fontSizeSmaller,
      color: theme.vars.palette.error.main,
      borderBottom: `1px solid ${theme.vars.palette.error.main}`,
      width: "100%",
      height: "100%"
    }
  });

export type AssetItemProps = {
  asset: Asset;
  draggable?: boolean;
  isSelected?: boolean;
  showDeleteButton?: boolean;
  enableContextMenu?: boolean;
  showName?: boolean;
  showInfo?: boolean;
  showFiletype?: boolean;
  showDuration?: boolean;
  showFileSize?: boolean;
  /** Star toggle on the thumbnail. Defaults to `enableContextMenu`. */
  showFavoriteButton?: boolean;
  onSelect?: () => void;
  onDragStart?: (assetId: string) => string[];
  onSetCurrentAudioAsset?: (asset: Asset) => void;
  onDoubleClick?: (asset: Asset) => void;
};

const AssetItem: React.FC<AssetItemProps> = (props) => {
  const { t } = useTranslation("translation", {
    keyPrefix: "i18n-next42-assets-grid"
  });
  const theme = useTheme();
  const assetStyles = useMemo(() => styles(theme), [theme]);
  const deleteButtonSx = useMemo(
    () => ({
      borderRadius: BORDER_RADIUS.circle,
      backgroundColor: `rgb(${theme.vars.palette.common.blackChannel} / 0.72)`,
      color: theme.vars.palette.common.white,
      border: `1px solid rgb(${theme.vars.palette.common.whiteChannel} / 0.24)`,
      boxShadow: SHADOW(theme).sm,
      backdropFilter: "blur(4px)",
      "&:hover": {
        backgroundColor: theme.vars.palette.error.main,
        color: theme.vars.palette.error.contrastText,
        borderColor: theme.vars.palette.error.main,
        transform: "scale(1.06)"
      }
    }),
    [theme]
  );
  const {
    asset,
    draggable = true,
    isSelected,
    showDeleteButton = true,
    enableContextMenu = true,
    showName = true,
    showInfo = true,
    showFiletype = true,
    showDuration = true,
    showFileSize = true,
    showFavoriteButton = enableContextMenu,
    onSelect,
    onDoubleClick,
    onSetCurrentAudioAsset
  } = props;

  const assetItemSize = useSettingsStore(
    (state) => state.settings.assetItemSize
  );
  const assetsOrder = useSettingsStore(
    (state) => state.settings.assetsOrder
  );

  const {
    handleDrag,
    handleDragEnd,
    handleContextMenu,
    handleDelete
  } = useAssetActions(asset);

  // Combine related type checks into a single useMemo for better performance
  const {
    assetType,
    assetFileEnding,
    isImage,
    isSvg,
    isText,
    isAudio,
    isVideo,
    isPdf,
    isJson,
    isCsv
  } = useMemo(() => {
    const contentType = asset?.content_type || "";
    const name = asset?.name || "";
    const parts = contentType.split("/");

    return {
      assetType: parts[0] || "unknown",
      assetFileEnding: parts[1] || "unknown",
      isSvg:
        contentType === "image/svg+xml" || name.toLowerCase().endsWith(".svg"),
      isImage:
        contentType.match("image") !== null ||
        name.toLowerCase().endsWith(".svg"),
      isText: contentType.match("text") !== null,
      isAudio: contentType.match("audio") !== null,
      isVideo: contentType.match("video") !== null,
      isPdf: contentType.match("pdf") !== null,
      isJson: contentType.includes("json") || name.toLowerCase().endsWith(".json"),
      isCsv: contentType.includes("csv") || name.toLowerCase().endsWith(".csv")
    };
  }, [asset?.content_type, asset?.name]);

  // Videos have no paintable fallback: `get_url` is an MP4, which no browser
  // renders as a background image. When the server thumbnail is missing we ask
  // the server to repair it in the background and decode a poster frame locally.
  const repairAssetId = asset?.offline ? null : asset?.id;
  const videoThumbUrl = useVideoThumbnail(
    isVideo ? asset?.thumb_url : null,
    isVideo ? asset?.get_url : null,
    isVideo ? repairAssetId : null
  );
  const [isVideoHovered, setIsVideoHovered] = useState(false);
  const handleMouseEnter = useCallback(() => {
    if (isVideo && !asset?.offline && !isCoarsePointer()) {
      setIsVideoHovered(true);
    }
  }, [isVideo, asset?.offline]);
  const handleMouseLeave = useCallback(() => {
    setIsVideoHovered(false);
  }, []);
  const hoverVideoSrc = useMemo(() => {
    if (!isVideo || !isVideoHovered || asset?.offline) {
      return null;
    }
    const candidate =
      asset?.proxy_status === "ready" && asset?.proxy_url
        ? asset.proxy_url
        : asset?.get_url;
    return asResolvedMediaUrl(candidate);
  }, [
    isVideo,
    isVideoHovered,
    asset?.offline,
    asset?.proxy_status,
    asset?.proxy_url,
    asset?.get_url
  ]);

  // Audio assets render their server-generated waveform thumbnail when present
  // (repaired in the background when missing) and fall back to AudioFileIcon.
  const audioThumbUrl = useAudioThumbnail(
    isAudio ? asset?.thumb_url : null,
    isAudio ? repairAssetId : null
  );

  // A fresh upload can be listed before its thumbnail is written. The hook
  // shows the full image until the thumbnail loads, instead of a black tile.
  const rasterThumbUrl = useImageThumbnail(
    isImage && !isSvg ? asset?.thumb_url : null,
    isImage && !isSvg ? asset?.get_url : null
  );
  const imageUrl = isSvg ? asset.get_url : rasterThumbUrl;

  const metaLine = [
    assetsOrder === "date" && asset.created_at && assetItemSize > 2
      ? new Date(asset.created_at).toLocaleDateString()
      : null,
    showDuration && asset.duration ? secondsToHMS(asset.duration) : null
  ]
    .filter(Boolean)
    .join(" · ");

  const handleAudioClick = useCallback(() => {
    onSetCurrentAudioAsset?.(asset);
  }, [asset, onSetCurrentAudioAsset]);

  // Memoize click handler to prevent unnecessary re-renders
  const handleItemClick = useCallback(() => {
    onSelect?.();
    // Touch has no reliable dblclick, so a tap has to both select and open.
    if (isCoarsePointer()) {
      onDoubleClick?.(asset);
    }
  }, [onSelect, onDoubleClick, asset]);

  const handleItemKeyDown = useActivateOnKey(handleItemClick);

  const setAssetFavorite = useSetAssetFavorite();
  const handleToggleFavorite = useCallback(
    (favorite: boolean) => setAssetFavorite([asset.id], favorite),
    [setAssetFavorite, asset.id]
  );

  const handleDoubleClickWithStop = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    if (onDoubleClick) {
      onDoubleClick(asset);
    }
  }, [onDoubleClick, asset]);

  const hasFileStatus = asset.offline === true || asset.linked === true;
  const showFiletypeStat =
    !hasFileStatus && showInfo && showFiletype && Boolean(assetFileEnding) && assetItemSize > 3;
  const showFileSizeStat =
    !hasFileStatus &&
    showInfo &&
    showFileSize &&
    asset.size !== undefined &&
    asset.size !== null &&
    asset.size > 0 &&
    assetItemSize > 3;

  const result = (
    <div
      css={assetStyles}
      className={`asset-item ${assetType}${isSvg ? " svg" : ""} ${isSelected ? "selected" : ""}`}
      onContextMenu={(e) => handleContextMenu(e, enableContextMenu)}
      key={asset.id}
      draggable={draggable}
      onDragStart={handleDrag}
      onDragEnd={handleDragEnd}
      onDoubleClick={handleDoubleClickWithStop}
      onClick={handleItemClick}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      role="button"
      tabIndex={0}
      aria-label={asset.name}
      onKeyDown={handleItemKeyDown}
    >
      <div className={`asset ${isImage ? "alpha-surface" : ""}`}>
        {!asset.get_url && <div className="asset-missing" />}
        {isImage && (
          <>
            {!asset.get_url && <ImageIcon className="placeholder" />}
            {asset.get_url && (
              <>
                <div
                  className="image"
                  style={{
                    backgroundImage: `url(${imageUrl})`
                  }}
                  aria-label={asset.id}
                />
                <div
                  className="image-aspect-ratio"
                  style={{
                    backgroundImage: `url(${imageUrl})`
                  }}
                  aria-label={asset.id}
                />
              </>
            )}
          </>
        )}
        {isText && !isJson && !isCsv && (
          <TextSnippetIcon
            className="placeholder"
            titleAccess={asset.content_type || t("fileTypes.text")}
          />
        )}
        {isAudio && (
          audioThumbUrl ? (
            <div
              className="image audio-waveform"
              style={{ backgroundImage: `url(${audioThumbUrl})` }}
              onClick={handleAudioClick}
              aria-label={asset.id}
            />
          ) : (
            <AudioFileIcon
              style={{ color: `var(--c_${assetType})` }}
              onClick={handleAudioClick}
              className="placeholder"
              titleAccess={asset.content_type || t("fileTypes.audio")}
            />
          )
        )}
        {isVideo && (
          <>
            {videoThumbUrl ? (
              <div
                className="image"
                style={{ backgroundImage: `url(${videoThumbUrl})` }}
                aria-label={asset.id}
              />
            ) : (
              <VideoFileIcon
                className="placeholder"
                style={{ color: `var(--c_${assetType})`, zIndex: Z_INDEX.raised }}
                titleAccess={asset.content_type || t("fileTypes.video")}
              />
            )}
            {hoverVideoSrc && (
              <HoverVideoPreview
                src={hoverVideoSrc}
                poster={asResolvedMediaUrl(videoThumbUrl) ?? ""}
                label={asset.name}
              />
            )}
          </>
        )}
        {isPdf && (
          <>
            {!asset.thumb_url && (
              <PictureAsPdfIcon
                className="placeholder"
                style={{ color: `var(--c_${assetType})` }}
                titleAccess={asset.content_type || t("fileTypes.pdf")}
              />
            )}
            {asset.thumb_url && (
              // The server renders the first page to a JPEG; `get_url` is the
              // PDF itself, which no browser paints as a background image — it
              // only pulls the whole document down behind an empty tile.
              <div
                className="image"
                style={{
                  backgroundImage: `url(${asset.thumb_url})`
                }}
                aria-label={asset.id}
              />
            )}
          </>
        )}
        {isJson && (
          <DataObjectIcon
            className="placeholder"
            style={{ color: `var(--c_${assetType})` }}
            titleAccess={asset.content_type || t("fileTypes.json")}
          />
        )}
        {isCsv && (
          <TableChartIcon
            className="placeholder"
            style={{ color: `var(--c_${assetType})` }}
            titleAccess={asset.content_type || t("fileTypes.csv")}
          />
        )}
        {!isImage &&
          !isVideo &&
          !isAudio &&
          !isText &&
          !isPdf &&
          !isJson &&
          !isCsv && (
            <InsertDriveFileIcon
              className="placeholder"
              style={{ color: `var(--c_${assetType})` }}
              titleAccess={asset.content_type || t("fileTypes.unknown")}
            />
          )}
        {showFavoriteButton && (
          <FavoriteButton
            className={`asset-favorite${asset.favorite ? " is-favorite" : ""}`}
            isFavorite={asset.favorite === true}
            onToggle={handleToggleFavorite}
          />
        )}
        {showInfo && showName && assetItemSize > 1 && (
          <div className="asset-caption">
            <Text
              className={`name ${assetItemSize > 4 ? "large" : ""}`}
            >
              {asset.name}
            </Text>
            {metaLine && <Text className="meta">{metaLine}</Text>}
          </div>
        )}
        <div className="asset-top-bar">
          <div className="asset-top-left">
            {hasFileStatus ? (
              <AssetFileStatus
                asset={asset}
                showActions={assetItemSize > 1}
                className="asset-file-status"
              />
            ) : (
              (showFiletypeStat || showFileSizeStat) && (
                <div className="asset-file-stats">
                  {showFiletypeStat && (
                    <Text
                      className="filetype info"
                      size="smaller"
                      title={asset.content_type || t("fileTypes.unknownContentType")}
                      style={{
                        color: `var(--c_${assetType}, var(--palette-common-white))`,
                        textTransform: "uppercase"
                      }}
                    >
                      {assetFileEnding}
                    </Text>
                  )}
                  {showFileSizeStat && asset.size != null && (
                    <Text
                      className="filesize info"
                      title={t("fileSize", { size: formatFileSize(asset.size) })}
                    >
                      {formatFileSize(asset.size)}
                    </Text>
                  )}
                </div>
              )
            )}
          </div>
          <div className="asset-top-right">
            {showDeleteButton && (
              <div className="asset-delete-overlay">
                <DeleteButton
                  className="asset-delete"
                  onClick={handleDelete}
                  buttonSize="small"
                  sx={deleteButtonSx}
                />
              </div>
            )}
            {isSelected && (
              <span
                className="asset-selection-badge"
                data-testid="asset-selection-badge"
                aria-hidden="true"
              />
            )}
          </div>
        </div>
      </div>
    </div>
  );

  return result;
};

// Optimized memo: only re-render when THIS asset's selection state changes
export default memo(AssetItem, (prevProps, nextProps) => {
  // Only re-render if this specific asset's selection state changed
  // or if other relevant props changed
  const selectionChanged = prevProps.isSelected !== nextProps.isSelected;
  const assetChanged =
    prevProps.asset.id !== nextProps.asset.id ||
    prevProps.asset.name !== nextProps.asset.name ||
    prevProps.asset.thumb_url !== nextProps.asset.thumb_url ||
    prevProps.asset.get_url !== nextProps.asset.get_url ||
    prevProps.asset.proxy_status !== nextProps.asset.proxy_status ||
    prevProps.asset.proxy_url !== nextProps.asset.proxy_url ||
    prevProps.asset.updated_at !== nextProps.asset.updated_at ||
    prevProps.asset.offline !== nextProps.asset.offline ||
    prevProps.asset.linked !== nextProps.asset.linked ||
    prevProps.asset.favorite !== nextProps.asset.favorite;
  const functionsChanged =
    prevProps.onSelect !== nextProps.onSelect ||
    prevProps.onDoubleClick !== nextProps.onDoubleClick;

  const shouldUpdate = selectionChanged || assetChanged || functionsChanged;

  return !shouldUpdate; // memo returns true to skip re-render
});
