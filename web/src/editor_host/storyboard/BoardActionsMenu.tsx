/**
 * The board toolbar's overflow: the actions a creator reaches for now and
 * then (restyling the board, exporting it, handing its media to a workflow).
 * Keeping them behind one button leaves the toolbar to the steps of making
 * the film: add shots, preview, settings, render.
 *
 * In the workspace document bar the menu also takes the board's secondary
 * steps (`leadingItems`), which sit above these.
 */

import React, { memo, useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import AccountTreeOutlinedIcon from "@mui/icons-material/AccountTreeOutlined";
import DashboardOutlinedIcon from "@mui/icons-material/DashboardOutlined";
import DownloadIcon from "@mui/icons-material/Download";
import MoreVertIcon from "@mui/icons-material/MoreVert";
import PaletteOutlinedIcon from "@mui/icons-material/PaletteOutlined";

import { useInStudio } from "../../studio/StudioContext";
import { openStoryboardOnCanvas } from "../../components/creative_canvas/openStoryboardCanvas";
import { SendToWorkflowMenu } from "../../components/workflows/SendToWorkflowMenu";
import { useNotificationStore } from "../../stores/NotificationStore";
import { useWorkspaceTabsStore } from "../../stores/WorkspaceTabsStore";
import { getErrorMessage } from "../../utils/errorHandling";
import {
  Divider,
  EditorMenu,
  MenuItemPrimitive,
  ToolbarIconButton
} from "../../components/ui_primitives";
import type { WorkflowMediaItem } from "../../hooks/handlers/useGenerationToCanvas";

interface BoardActionsMenuProps {
  storyboardId?: string;
  title?: string;
  projectId?: string;
  onChangeStyle: () => void;
  onDownloadZip: () => void;
  /** True while the archive is being packed; the item waits for it. */
  downloading: boolean;
  hasShots: boolean;
  /** Every still and clip on the board, for "Send to workflow". */
  workflowMedia: readonly WorkflowMediaItem[];
  /** Keyed items drawn first, then a divider. Each gets a close callback. */
  leadingItems?: (close: () => void) => React.ReactNode[];
}

const BoardActionsMenu: React.FC<BoardActionsMenuProps> = ({
  storyboardId,
  title,
  projectId,
  onChangeStyle,
  onDownloadZip,
  downloading,
  hasShots,
  workflowMedia,
  leadingItems
}) => {
  const { t } = useTranslation();
  const inStudio = useInStudio();
  const [button, setButton] = useState<HTMLButtonElement | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [sendOpen, setSendOpen] = useState(false);

  const openMenu = useCallback(() => setMenuOpen(true), []);
  const closeMenu = useCallback(() => setMenuOpen(false), []);
  const closeSend = useCallback(() => setSendOpen(false), []);
  const changeStyle = useCallback(() => {
    setMenuOpen(false);
    onChangeStyle();
  }, [onChangeStyle]);
  const downloadZip = useCallback(() => {
    setMenuOpen(false);
    onDownloadZip();
  }, [onDownloadZip]);
  const openSend = useCallback(() => {
    setMenuOpen(false);
    setSendOpen(true);
  }, []);
  const openOnCanvas = useCallback(() => {
    setMenuOpen(false);
    const activeTab = useWorkspaceTabsStore.getState().getActiveTab();
    const resolvedStoryboardId =
      storyboardId ??
      (activeTab?.type === "storyboard" ? activeTab.ref : undefined);
    if (!resolvedStoryboardId) {
      return;
    }
    const resolvedProjectId = projectId ?? activeTab?.projectId;
    const resolvedTitle =
      title ??
      (activeTab?.type === "storyboard" && activeTab.title
        ? `${activeTab.title} Canvas`
        : undefined);
    void openStoryboardOnCanvas({
      storyboardId: resolvedStoryboardId,
      title: resolvedTitle,
      projectId: resolvedProjectId
    }).catch((error: unknown) => {
      useNotificationStore.getState().addNotification({
        type: "error",
        alert: true,
        dismissable: true,
        content: getErrorMessage(error, "Could not open storyboard on canvas")
      });
    });
  }, [storyboardId, title, projectId]);

  return (
    <>
      <ToolbarIconButton
        ref={setButton}
        icon={<MoreVertIcon fontSize="small" />}
        tooltip={t("screens4_11.storyboard.boardActions.moreActions")}
        ariaLabel={t("screens4_11.storyboard.boardActions.moreActions")}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        onClick={openMenu}
      />
      <EditorMenu
        anchorEl={button}
        open={menuOpen}
        onClose={closeMenu}
        anchorOrigin={{ vertical: "bottom", horizontal: "right" }}
        transformOrigin={{ vertical: "top", horizontal: "right" }}
        slotProps={{
          list: { "aria-label": t("screens4_11.storyboard.boardActions.menuLabel") }
        }}
      >
        {leadingItems && [
          ...leadingItems(closeMenu),
          <Divider key="leading-divider" />
        ]}
        <MenuItemPrimitive
          label={t("screens4_11.storyboard.boardActions.openOnCanvas", {
            defaultValue: "Open on canvas"
          })}
          icon={<DashboardOutlinedIcon fontSize="small" />}
          onClick={openOnCanvas}
        />
        <MenuItemPrimitive
          label={t("screens4_11.storyboard.boardActions.changeStyle")}
          icon={<PaletteOutlinedIcon fontSize="small" />}
          onClick={changeStyle}
        />
        <MenuItemPrimitive
          label={
            downloading
              ? t("screens4_11.storyboard.boardActions.preparingZip")
              : t("screens4_11.storyboard.boardActions.downloadZip")
          }
          icon={<DownloadIcon fontSize="small" />}
          disabled={!hasShots || downloading}
          onClick={downloadZip}
        />
        {!inStudio && (
          <MenuItemPrimitive
            label={t("screens4_11.storyboard.boardActions.sendToWorkflow")}
            secondary={
              workflowMedia.length === 0
                ? t("screens4_11.storyboard.boardActions.renderBeforeSend")
                : undefined
            }
            icon={<AccountTreeOutlinedIcon fontSize="small" />}
            disabled={workflowMedia.length === 0}
            onClick={openSend}
          />
        )}
      </EditorMenu>
      {sendOpen && (
        <SendToWorkflowMenu
          items={workflowMedia}
          anchorEl={button}
          onClose={closeSend}
        />
      )}
    </>
  );
};

export default memo(BoardActionsMenu);
