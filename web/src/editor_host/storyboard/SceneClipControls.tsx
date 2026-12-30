/**
 * SceneClipControls
 *
 * Quiet scene header controls: `Scene clip…` reveals on scene-header hover
 * when no scene clip exists yet, and any existing scene clips fold into one
 * compact pill (opening the clip directly when there is one, or a menu of
 * clips when there are several).
 */

import React, { memo, useCallback, useState } from "react";
import type { SceneClipDirection, Shot } from "@nodetool-ai/protocol";
import { useTranslation } from "react-i18next";
import MovieOutlinedIcon from "@mui/icons-material/MovieOutlined";

import {
  Chip,
  EditorButton,
  EditorMenu,
  MenuItemPrimitive
} from "../../components/ui_primitives";
import { sceneClipStatus } from "./sceneClips";

export interface SceneClipControlsProps {
  /** The scene's id, or null for the implicit legacy group. */
  sceneId: string | null;
  /** The scene's shots in board order. */
  sceneShots: readonly Shot[];
  /** Every shot on the board, which a clip's run is resolved against. */
  boardShots: readonly Shot[];
  /** The scene clips holding a shot of this scene. */
  clips: readonly SceneClipDirection[];
  /** Opens the dialog on `clip`, or on a new one when null. */
  onOpen: (sceneId: string | null, clip: SceneClipDirection | null) => void;
}

const SceneClipControlsInner: React.FC<SceneClipControlsProps> = ({
  sceneId,
  sceneShots,
  boardShots,
  clips,
  onOpen
}) => {
  const { t, i18n } = useTranslation();
  const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);
  const number = (value: number): string =>
    new Intl.NumberFormat(i18n.language).format(value);
  const handleNew = useCallback(
    () => onOpen(sceneId, null),
    [onOpen, sceneId]
  );
  if (sceneShots.length < 2) {
    return null;
  }

  const describedClips = clips.map((clip) => {
    const positions = clip.shot_ids
      .map((id) => sceneShots.findIndex((shot) => shot.id === id))
      .filter((index) => index >= 0)
      .map((index) => index + 1)
      .sort((a, b) => a - b);
    const first = positions[0];
    const last = positions[positions.length - 1];
    const label =
      first === undefined
        ? t("screens4_14.storyboard.sceneClip.sceneClip")
        : first === last
          ? t("screens4_14.storyboard.sceneClip.shot", {
              count: first,
              number: number(first)
            })
          : t("screens4_14.storyboard.sceneClip.shotRange", {
              first: number(first),
              last: number(last)
            });
    const status = t(
      `screens4_14.storyboard.sceneClip.status.${sceneClipStatus(boardShots, clip)}`
    );
    return {
      clip,
      label,
      status,
      ariaLabel: t("screens4_14.storyboard.sceneClip.openClip", {
        label,
        status
      })
    };
  });

  if (describedClips.length === 0) {
    return (
      <EditorButton
        size="small"
        variant="text"
        className="scene-header-hover-action"
        startIcon={<MovieOutlinedIcon />}
        onClick={handleNew}
      >
        {t("screens4_14.storyboard.sceneClip.new")}
      </EditorButton>
    );
  }

  if (describedClips.length === 1) {
    const single = describedClips[0];
    return (
      <>
        <Chip
          compact
          variant="outlined"
          label={`${single.label} · ${single.status}`}
          aria-label={single.ariaLabel}
          data-testid="scene-clip-button"
          onClick={() => onOpen(sceneId, single.clip)}
        />
        <EditorButton
          size="small"
          variant="text"
          className="scene-header-hover-action"
          startIcon={<MovieOutlinedIcon />}
          onClick={handleNew}
        >
          {t("screens4_14.storyboard.sceneClip.new")}
        </EditorButton>
      </>
    );
  }

  const summaryLabel = t("screens4_14.storyboard.sceneClip.countSummary", {
    count: describedClips.length,
    defaultValue:
      describedClips.length === 1
        ? "{{count}} scene clip"
        : "{{count}} scene clips"
  });

  return (
    <>
      <Chip
        compact
        variant="outlined"
        label={summaryLabel}
        data-testid="scene-clip-button"
        aria-haspopup="menu"
        aria-expanded={menuAnchor !== null}
        onClick={(event) => setMenuAnchor(event.currentTarget)}
      />
      <EditorMenu
        open={menuAnchor !== null}
        anchorEl={menuAnchor}
        onClose={() => setMenuAnchor(null)}
        anchorOrigin={{ vertical: "bottom", horizontal: "right" }}
        transformOrigin={{ vertical: "top", horizontal: "right" }}
      >
        {describedClips.map((entry) => (
          <MenuItemPrimitive
            key={entry.clip.id}
            label={`${entry.label} · ${entry.status}`}
            onClick={() => {
              setMenuAnchor(null);
              onOpen(sceneId, entry.clip);
            }}
          />
        ))}
        <MenuItemPrimitive
          dividerBefore
          icon={<MovieOutlinedIcon fontSize="small" />}
          label={t("screens4_14.storyboard.sceneClip.new")}
          onClick={() => {
            setMenuAnchor(null);
            handleNew();
          }}
        />
      </EditorMenu>
    </>
  );
};

export const SceneClipControls = memo(SceneClipControlsInner);
SceneClipControls.displayName = "SceneClipControls";

export default SceneClipControls;
