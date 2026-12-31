import React from "react";
import { ImageIcon, AudiotrackIcon, MovieIcon, InsertDriveFileIcon } from "@nodetool-ai/ui/icons";

import { SPACING, Tooltip } from "../../../ui_primitives";
import { useAssetById } from "../../../../serverState/useAssetById";
import { assetMediaKind, parseAssetUri } from "./promptTokens";
import "./AssetMentionChip.css";

// One pill for every asset mention: a leading thumbnail (image / video) or a
// type icon (audio / file), then the asset name. The name is always visible so
// near-identical generations are distinguishable inline, not just on hover.
// Hover preview: the inline thumbnail is too small to read, so show the full
// frame in a card on hover.
export const AssetMentionChip: React.FC<{
  uri: string;
  label: string;
  thumb?: string;
}> = ({ uri, label, thumb }) => {
  const { assetId, ext } = parseAssetUri(uri);
  const kind = assetMediaKind(ext);
  const wantsPreview = kind === "image" || kind === "video";
  // Resolve from the store to (a) recover a preview URL when none was handed in
  // (e.g. after reloading a saved prompt) and (b) keep the label in sync when
  // the asset is renamed from the mention picker or asset library.
  const { data: resolved } = useAssetById(assetId || undefined);
  const inlineThumbUrl =
    thumb || resolved?.thumb_url || resolved?.get_url || undefined;
  const displayLabel = resolved?.name || label;
  // Inline thumbnail: only image / video carry a meaningful tiny frame.
  const hasInlineThumb = wantsPreview && !!inlineThumbUrl;
  // Hover preview: any asset with an image-safe thumbnail — images, video
  // frames, audio waveforms, PDF first pages. thumb_url is always a JPEG; only
  // fall back to get_url for actual images (a video/file get_url isn't one).
  const hoverPreviewUrl =
    thumb ||
    resolved?.thumb_url ||
    (kind === "image" ? resolved?.get_url : undefined) ||
    undefined;
  const showHoverPreview = !!hoverPreviewUrl;

  const Icon =
    kind === "image"
      ? ImageIcon
      : kind === "audio"
        ? AudiotrackIcon
        : kind === "video"
          ? MovieIcon
          : InsertDriveFileIcon;

  const chip = (
    <span
     
      className={`asset-mention-chip nodrag${
        hasInlineThumb ? " asset-mention-preview" : ""
      } nt-web-asset-mention-chip-5907e6-chip-styles`}
      contentEditable={false}
      title={showHoverPreview ? undefined : displayLabel}
    >
      {hasInlineThumb ? (
        <img className="chip-thumb" src={inlineThumbUrl} alt="" />
      ) : (
        <Icon className="chip-icon" />
      )}
      <span className="chip-label">{displayLabel}</span>
    </span>
  );

  if (!showHoverPreview) {
    return chip;
  }

  return (
    <Tooltip
      placement="top"
      title={
        <div className="nt-web-asset-mention-chip-5907e6-preview-card-styles">
          <img src={hoverPreviewUrl} alt={displayLabel} />
          <span className="preview-name">{displayLabel}</span>
        </div>
      }
      slotProps={{
        tooltip: {
          sx: {
            p: 0,
            m: 0,
            maxWidth: "none",
            backgroundColor: "transparent"
          }
        }
      }}
    >
      {chip}
    </Tooltip>
  );
};
