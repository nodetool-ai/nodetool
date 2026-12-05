import React, { useCallback } from "react";
import { useShallow } from "zustand/react/shallow";

import { useCombo } from "../../stores/KeyPressedStore";
import { useAppHeaderStore } from "../../stores/AppHeaderStore";
import { useModelDownloadStore } from "../../stores/ModelDownloadStore";
import { useMenuHandler } from "../../hooks/useIpcRenderer";
import type { MenuEventData } from "../../window";
import { openPageTab, openSettingsTab } from "../workspace/openPageTab";

/**
 * App-wide keyboard shortcuts and Electron menu events for the workspace
 * shell: Help, Keyboard Shortcuts, Downloads, Settings, and the manager pages.
 * Renders nothing. The rail mounts it on every workspace surface, so the
 * shortcuts work on any tab, not only while the node editor has focus.
 */
const AppShortcuts: React.FC = () => {
  const { handleOpenHelp, setHelpIndex } = useAppHeaderStore(
    useShallow((state) => ({
      handleOpenHelp: state.handleOpenHelp,
      setHelpIndex: state.setHelpIndex
    }))
  );
  const openDownloadsDialog = useModelDownloadStore((state) => state.openDialog);

  const handleShowKeyboardShortcuts = useCallback(() => {
    setHelpIndex(1);
    handleOpenHelp();
  }, [setHelpIndex, handleOpenHelp]);

  // Cmd+/ (Mac) or Ctrl+/ (Win/Linux) opens Help at the Keyboard Shortcuts tab.
  useCombo(["Meta", "/"], handleShowKeyboardShortcuts);
  useCombo(["Control", "/"], handleShowKeyboardShortcuts);

  const handleMenuEvent = useCallback(
    (data: MenuEventData) => {
      switch (data.type) {
        case "showKeyboardShortcuts":
          handleShowKeyboardShortcuts();
          break;
        case "openHelp":
          handleOpenHelp();
          break;
        case "openDownloads":
          openDownloadsDialog();
          break;
        case "openModelManager":
          openPageTab("models");
          break;
        case "openPackageManager":
          openPageTab("packages");
          break;
        default:
          break;
      }
    },
    [handleShowKeyboardShortcuts, handleOpenHelp, openDownloadsDialog]
  );
  useMenuHandler(handleMenuEvent);

  // Cmd+, (Mac) or Ctrl+, (Win/Linux) opens Settings as a workspace tab.
  const handleOpenSettingsShortcut = useCallback(() => {
    openSettingsTab();
  }, []);
  useCombo(["Meta", ","], handleOpenSettingsShortcut);
  useCombo(["Control", ","], handleOpenSettingsShortcut);

  return null;
};

AppShortcuts.displayName = "AppShortcuts";

export default AppShortcuts;
