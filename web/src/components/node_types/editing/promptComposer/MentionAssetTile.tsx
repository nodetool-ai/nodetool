/**
 * MentionAssetTile — a large, scannable asset tile for the `@`-mention picker.
 *
 * Larger than the asset-grid default so similar generations are easy to tell
 * apart: a thumbnail with the reference name below it (clamped to two lines so
 * the distinguishing tail of a name like `inpaint-result-3.png` survives), a
 * play marker on video frames, and inline rename (double-click the name, or the
 * pencil that floats on the thumbnail). Saving routes through `onRename`, which
 * the picker wires to `AssetStore.update({ id, name })` so the change syncs to
 * the asset library.
 */
import React, {
  useCallback,
  useLayoutEffect,
  useRef,
  useState
} from "react";
import { useTranslation } from "react-i18next";
import { ImageIcon, AudiotrackIcon, MovieIcon, InsertDriveFileIcon, FolderOutlinedIcon as FolderIcon, EditOutlinedIcon as EditIcon, PlayArrowIcon } from "@nodetool-ai/ui/icons";

import { Tooltip } from "../../../ui_primitives";
import type { Asset } from "../../../../stores/ApiTypes";
import "./MentionAssetTile.css";

type MediaKind = "image" | "video" | "audio" | "folder" | "other";

const mediaKindOf = (asset: Asset): MediaKind => {
  const ct = (asset.content_type ?? "").toLowerCase();
  if (ct === "folder") {
    return "folder";
  }
  if (ct.startsWith("image/")) {
    return "image";
  }
  if (ct.startsWith("video/")) {
    return "video";
  }
  if (ct.startsWith("audio/")) {
    return "audio";
  }
  return "other";
};

const MEDIA_ICON = {
  image: ImageIcon,
  video: MovieIcon,
  audio: AudiotrackIcon,
  folder: FolderIcon,
  other: InsertDriveFileIcon
} satisfies Record<MediaKind, typeof ImageIcon>;

interface MentionAssetTileProps {
  asset: Asset;
  selected: boolean;
  onSelect: () => void;
  onMouseEnter?: () => void;
  /**
   * Persist a new name. Resolves on success; rejects to surface an inline
   * error (e.g. a name collision) without exiting edit mode.
   */
  onRename: (id: string, name: string) => Promise<void>;
  /**
   * Put the tile in the tab order and select it with Enter or Space. The
   * `@`-mention menus leave this off because focus stays in the editor there.
   */
  focusable?: boolean;
}

export const MentionAssetTile: React.FC<MentionAssetTileProps> = React.memo(({
  asset,
  selected,
  onSelect,
  onMouseEnter,
  onRename,
  focusable = false
}) => {
  const { t } = useTranslation();
  const kind = mediaKindOf(asset);
  const previewUrl =
    kind === "image" || kind === "video"
      ? asset.thumb_url || asset.get_url || undefined
      : undefined;
  const MediaIcon = MEDIA_ICON[kind];
  const showPlayBadge = kind === "video" && !!previewUrl;
  const displayName = asset.name || asset.id;

  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(displayName);
  const [error, setError] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const startEditing = useCallback(() => {
    setDraft(asset.name || asset.id);
    setError(false);
    setEditing(true);
  }, [asset.name, asset.id]);

  useLayoutEffect(() => {
    if (editing) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [editing]);

  const commit = useCallback(async () => {
    const next = draft.trim();
    if (!next || next === displayName) {
      setEditing(false);
      return;
    }
    try {
      await onRename(asset.id, next);
      setEditing(false);
    } catch {
      setError(true);
      inputRef.current?.focus();
    }
  }, [draft, displayName, onRename, asset.id]);

  return (
    <div
      className={`mention-asset-tile${selected ? " selected" : ""}`}
      role="option"
      aria-selected={selected}
      tabIndex={focusable ? 0 : -1}
      onKeyDown={
        focusable
          ? (e) => {
              if (!editing && (e.key === "Enter" || e.key === " ")) {
                e.preventDefault();
                onSelect();
              }
            }
          : undefined
      }
      onMouseDown={(e) => e.preventDefault()}
      onMouseEnter={onMouseEnter}
      onClick={() => {
        if (!editing) {
          onSelect();
        }
      }}
    >
      <div className="thumb">
        {previewUrl ? (
          <img src={previewUrl} alt="" />
        ) : (
          <span className="media-icon" aria-hidden>
            <MediaIcon />
          </span>
        )}
        {showPlayBadge && (
          <span className="badge" aria-hidden>
            <PlayArrowIcon />
          </span>
        )}
        {!editing && (
          <button
            type="button"
            className="rename-button"
            aria-label={t("i18n-next34.assetMention.rename", {
              name: displayName
            })}
            onClick={(e) => {
              e.stopPropagation();
              startEditing();
            }}
          >
            <EditIcon />
          </button>
        )}
      </div>
      <div className="name-row">
        {editing ? (
          <input
            ref={inputRef}
            className={`name-input${error ? " error" : ""}`}
            value={draft}
            aria-label={t("i18n-next34.assetMention.assetName")}
            aria-invalid={error}
            onChange={(e) => {
              setDraft(e.target.value);
              setError(false);
            }}
            onClick={(e) => e.stopPropagation()}
            onMouseDown={(e) => e.stopPropagation()}
            onBlur={commit}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Enter") {
                e.preventDefault();
                void commit();
              } else if (e.key === "Escape") {
                e.preventDefault();
                setEditing(false);
              }
            }}
          />
        ) : (
          <Tooltip title={displayName}>
            <span
              className="name"
              onClick={(e) => e.stopPropagation()}
              onDoubleClick={(e) => {
                e.stopPropagation();
                startEditing();
              }}
            >
              {displayName}
            </span>
          </Tooltip>
        )}
      </div>
    </div>
  );
});

MentionAssetTile.displayName = "MentionAssetTile";

export default MentionAssetTile;
