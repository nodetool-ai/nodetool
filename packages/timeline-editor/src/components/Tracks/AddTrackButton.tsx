/**
 * AddTrackButton
 *
 * Compact "+ Track" affordance in the timeline toolbar. Opens a popover with
 * the track types (video / audio / overlay / subtitle / MIDI / chord);
 * selecting one adds a track with an auto-generated name. A picture track
 * (video, overlay) goes to the top, because the top track draws over the
 * ones below it: appended under a full-frame video, a title on a new
 * overlay track would never show. Other tracks are appended.
 */

import React, { memo, useCallback, useState } from "react";
import "../../styles/tracksOverlays.css";
import { useTranslation } from "react-i18next";
import { AddOutlinedIcon as AddIcon, VideocamOutlinedIcon, AudiotrackOutlinedIcon, LayersOutlinedIcon, SubtitlesOutlinedIcon, PianoOutlinedIcon, QueueMusicOutlinedIcon, CreateNewFolderOutlinedIcon } from "@nodetool-ai/ui/icons";

import type { TimelineTrack } from "@nodetool-ai/timeline";
import { useTimelineStore } from "../../stores/TimelineStore.js";
import {
  ContextMenu,
  MenuItemPrimitive,
  Tooltip
} from "@nodetool-ai/ui";

interface TrackTypeOption {
  type: TimelineTrack["type"];
  label: string;
  icon: React.ReactNode;
}

const TRACK_TYPES: TrackTypeOption[] = [
  {
    type: "video",
    label: "Video",
    icon: <VideocamOutlinedIcon fontSize="small" />
  },
  {
    type: "audio",
    label: "Audio",
    icon: <AudiotrackOutlinedIcon fontSize="small" />
  },
  {
    type: "overlay",
    label: "Overlay",
    icon: <LayersOutlinedIcon fontSize="small" />
  },
  {
    type: "subtitle",
    label: "Subtitle",
    icon: <SubtitlesOutlinedIcon fontSize="small" />
  },
  {
    type: "midi",
    label: "MIDI",
    icon: <PianoOutlinedIcon fontSize="small" />
  },
  {
    type: "chord",
    label: "Chord track",
    icon: <QueueMusicOutlinedIcon fontSize="small" />
  }
];

interface AddTrackButtonProps {
  /** Phone toolbar: drop the "Track" label, keep the icon and a 28px target. */
  compact?: boolean;
  testId?: string;
}

export const AddTrackButton: React.FC<AddTrackButtonProps> = memo(({ compact = false, testId = "add-track-button" }) => {
  const { t } = useTranslation();
  const addTrack = useTimelineStore((s) => s.addTrack);
  const insertTrack = useTimelineStore((s) => s.insertTrack);
  const addTrackFolder = useTimelineStore((s) => s.addTrackFolder);
  const [anchorEl, setAnchorEl] = useState<HTMLElement | null>(null);

  const handleOpen = useCallback((e: React.MouseEvent<HTMLElement>) => {
    setAnchorEl(e.currentTarget);
  }, []);

  const handleClose = useCallback(() => {
    setAnchorEl(null);
  }, []);

  const handleSelect = useCallback(
    (type: TimelineTrack["type"]) => {
      if (type === "video" || type === "overlay") {
        insertTrack(type, 0);
      } else {
        addTrack(type);
      }
      setAnchorEl(null);
    },
    [addTrack, insertTrack]
  );

  return (
    <>
      <Tooltip title={t("i18n-next59.tracks.addTrack")} describeChild>
        <button
          type="button"
          className="nt-timeline-toolbar-label-btn"
          data-compact={compact ? "true" : undefined}
          onClick={handleOpen}
          aria-label={t("i18n-next59.tracks.addTrack")}
          aria-haspopup="menu"
          data-testid={testId}
        >
          <AddIcon />
          {!compact && <span>{t("i18n-next59.tracks.track")}</span>}
        </button>
      </Tooltip>
      <ContextMenu
        open={Boolean(anchorEl)}
        anchorEl={anchorEl}
        onClose={handleClose}
        anchorOrigin={{ vertical: "bottom", horizontal: "left" }}
        transformOrigin={{ vertical: "top", horizontal: "left" }}
      >
        {TRACK_TYPES.map((opt) => (
          <MenuItemPrimitive
            key={opt.type}
            label={t(`i18n-next59.tracks.types.${opt.type}`)}
            icon={opt.icon}
            onClick={() => handleSelect(opt.type)}
          />
        ))}
        <MenuItemPrimitive
          dividerBefore
          label={t("i18n-next59.tracks.newTrackFolder")}
          icon={<CreateNewFolderOutlinedIcon fontSize="small" />}
          onClick={() => {
            addTrackFolder();
            setAnchorEl(null);
          }}
        />
      </ContextMenu>
    </>
  );
});

AddTrackButton.displayName = "AddTrackButton";
