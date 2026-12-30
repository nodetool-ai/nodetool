import React, { memo, useMemo, useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { ImageIcon } from "@nodetool-ai/ui/icons";
import { Asset } from "../../stores/ApiTypes";
import {
  DeleteButton,
  FavoriteButton,
  HoverVideoPreview,
  Text
} from "../ui_primitives";
import { secondsToHMS } from "../../utils/formatDateAndTime";
import { formatFileSize } from "../../utils/formatUtils";
import { useSettingsStore } from "../../stores/SettingsStore";
import { useAssetActions } from "./useAssetActions";
import AssetFileStatus from "./AssetFileStatus";
import AssetArt from "./art/AssetArt";
import { assetArtKind } from "./art/assetArtKind";
import { useSetAssetFavorite } from "../../serverState/useAssetFavorite";
import { useActivateOnKey } from "../../hooks/useActivateOnKey";
import {
  useStoredPicture,
  useVideoThumbnail
} from "../../hooks/useVideoThumbnail";
import { useImageThumbnail } from "../../hooks/useImageThumbnail";
import { isCoarsePointer } from "../../utils/isCoarsePointer";
import { asResolvedMediaUrl } from "../../utils/resolveMediaUri";
import "./AssetItem.css";

/** Characters of a long name that stay visible at its end. */
const NAME_TAIL = 8;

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

  const contentType = asset?.content_type || "";
  const [assetType = "unknown", assetFileEnding = "unknown"] =
    contentType.split("/").filter(Boolean);
  const kind = assetArtKind(asset);
  const isSvg = kind === "svg";
  const isImage = kind === "image" || isSvg;
  const isVideo = kind === "video";

  // Videos have no paintable fallback: `get_url` is an MP4, which no browser
  // renders as a background image. When the server thumbnail is missing we ask
  // the server to repair it in the background and decode a poster frame locally.
  // It repairs only what its content type calls a video.
  const repairAssetId =
    asset?.offline || !contentType.startsWith("video/") ? null : asset?.id;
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

  // A fresh upload can be listed before its thumbnail is written. The hook
  // shows the full image until the thumbnail loads, instead of a black tile.
  const rasterThumbUrl = useImageThumbnail(
    isImage && !isSvg ? asset?.thumb_url : null,
    isImage && !isSvg ? asset?.get_url : null
  );
  const imageUrl = isSvg ? asset.get_url : rasterThumbUrl;
  // The tile paints the full image when the thumbnail failed. When that one
  // fails too, the file is gone and the tile shows its type.
  const fullImageUrl =
    isImage && imageUrl !== asset.thumb_url ? imageUrl : null;
  const fullImage = useStoredPicture(fullImageUrl);
  const isImageGone = Boolean(fullImageUrl) && fullImage.failed;
  const showArt =
    isImageGone || (isVideo ? !videoThumbUrl : !isImage);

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
  const showCaption = showInfo && showName && assetItemSize > 1;
  const hasFooter = showArt && showCaption;
  const name = asset.name ?? "";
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
      <div
        className={`asset${isImage ? " alpha-surface" : ""}${hasFooter ? " has-footer" : ""}`}
      >
        {!asset.get_url && <div className="asset-missing" />}
        {showArt && (
          <div
            className="asset-art-area"
            onClick={kind === "audio" ? handleAudioClick : undefined}
          >
            <AssetArt asset={asset} kind={kind} />
          </div>
        )}
        {isImage && !isImageGone && (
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
        {isVideo && (
          <>
            {videoThumbUrl && (
              <div
                className="image"
                style={{ backgroundImage: `url(${videoThumbUrl})` }}
                aria-label={asset.id}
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
        {showFavoriteButton && (
          <FavoriteButton
            className={`asset-favorite${asset.favorite ? " is-favorite" : ""}`}
            isFavorite={asset.favorite === true}
            onToggle={handleToggleFavorite}
          />
        )}
        {hasFooter && (
          <div className="asset-caption" title={name}>
            <Text className="name">
              <span className="name-head">{name.slice(0, -NAME_TAIL)}</span>
              <span className="name-tail">{name.slice(-NAME_TAIL)}</span>
            </Text>
            {metaLine && assetItemSize > 2 && (
              <Text className="meta">{metaLine}</Text>
            )}
          </div>
        )}
        {showCaption && !hasFooter && (
          <div className="asset-caption">
            <Text
              className={`name ${assetItemSize > 4 ? "large" : ""}`}
            >
              {name}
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
                        color: `var(--c_${assetType}, var(--nt-color-primary-contrast))`,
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
