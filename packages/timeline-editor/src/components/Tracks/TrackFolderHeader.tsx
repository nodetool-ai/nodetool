import React, { useState } from "react";
import "../../styles/tracksCore.css";
import { useTranslation } from "react-i18next";
import { FolderOutlinedIcon, KeyboardArrowDownIcon, KeyboardArrowRightIcon, MoreVertIcon } from "@nodetool-ai/ui/icons";
import type { TimelineTrackFolder } from "@nodetool-ai/timeline";

import { useTimelineStore } from "../../stores/TimelineStore.js";
import {
  ContextMenu,
  Caption,
  FlexRow,
  InlineEditableText,
  MenuItemPrimitive,
  ToolbarIconButton
} from "@nodetool-ai/ui";
import { TRACK_FOLDER_HEIGHT_PX } from "./trackWindow.js";

interface TrackFolderHeaderProps {
  folder: TimelineTrackFolder;
  count: number;
  collapsed: boolean;
  onToggle: (folderId: string) => void;
}

export const TrackFolderHeader: React.FC<TrackFolderHeaderProps> = ({
  folder,
  count,
  collapsed,
  onToggle
}) => {
  const { t } = useTranslation();
  const renameTrackFolder = useTimelineStore((state) => state.renameTrackFolder);
  const removeTrackFolder = useTimelineStore((state) => state.removeTrackFolder);
  const [editing, setEditing] = useState(false);
  const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);

  return (
    <>
      <FlexRow
        align="center"
        fullWidth
        className="nt-timeline-track-folder-header"
        style={{ height: TRACK_FOLDER_HEIGHT_PX }}
        data-testid={`track-folder-${folder.id}`}
      >
        <ToolbarIconButton
          icon={
            collapsed ? (
              <KeyboardArrowRightIcon fontSize="small" />
            ) : (
              <KeyboardArrowDownIcon fontSize="small" />
            )
          }
          onClick={() => onToggle(folder.id)}
          aria-label={t(collapsed ? "i18n-next59.folder.expand" : "i18n-next59.folder.collapse", { name: folder.name })}
          aria-expanded={!collapsed}
          size="small"
          className="nt-timeline-track-folder-btn"
        />
        <FolderOutlinedIcon fontSize="small" aria-hidden />
        <InlineEditableText
          value={folder.name}
          editing={editing}
          onEditingChange={setEditing}
          onCommit={(name) => renameTrackFolder(folder.id, name)}
          ariaLabel={t("i18n-next59.folder.name", { name: folder.name })}
          title={t("i18n-next59.folder.renameHint")}
          displayAsInput
          className="nt-timeline-track-folder-name"
        />
        <Caption aria-label={t("i18n-next59.folder.trackCount", { count })}>({count})</Caption>
        <ToolbarIconButton
          icon={<MoreVertIcon fontSize="small" />}
          onClick={(event) => setMenuAnchor(event.currentTarget)}
          aria-label={t("i18n-next59.folder.options", { name: folder.name })}
          size="small"
          className="nt-timeline-track-folder-btn"
        />
      </FlexRow>
      <ContextMenu
        open={menuAnchor !== null}
        anchorEl={menuAnchor}
        onClose={() => setMenuAnchor(null)}
        placement="bottom-right"
      >
        <MenuItemPrimitive
          label={t("i18n-next59.folder.rename")}
          onClick={() => {
            setMenuAnchor(null);
            setEditing(true);
          }}
        />
        <MenuItemPrimitive
          label={t("i18n-next59.folder.ungroup")}
          onClick={() => {
            removeTrackFolder(folder.id);
            setMenuAnchor(null);
          }}
        />
      </ContextMenu>
    </>
  );
};
