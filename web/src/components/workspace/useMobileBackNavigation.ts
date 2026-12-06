import { useEffect, useRef } from "react";

import { useWorkspaceTabsStore } from "../../stores/WorkspaceTabsStore";
import { useOpenNewProjectTab } from "../../hooks/useProjects";
import {
  HOME_ENTRY,
  isSelfPop,
  recordTabEntry,
  sheetOfEntry,
  tabOfEntry
} from "../../utils/historyEntries";

/**
 * Give each document switch on a phone its own browser history entry, so
 * the system back gesture returns to the previous document instead of
 * leaving the app. An entry whose document was closed since is skipped.
 */
export const useMobileBackNavigation = (enabled: boolean): void => {
  const activeTabId = useWorkspaceTabsStore((state) => state.activeTabId);
  const openProjectHome = useOpenNewProjectTab();
  const restoring = useRef<string | null>(null);

  useEffect(() => {
    if (!enabled) {
      return;
    }
    if (restoring.current !== null && restoring.current === activeTabId) {
      restoring.current = null;
      return;
    }
    if (restoring.current === HOME_ENTRY && activeTabId) {
      // Going back to the home the app opened on opens the home tab in
      // that same entry.
      restoring.current = null;
      recordTabEntry(activeTabId, true);
      return;
    }
    recordTabEntry(activeTabId ?? HOME_ENTRY);
  }, [enabled, activeTabId]);

  useEffect(() => {
    if (!enabled) {
      return;
    }
    const onPop = (event: PopStateEvent) => {
      if (isSelfPop() || sheetOfEntry(event.state)) {
        return;
      }
      const tabId = tabOfEntry(event.state);
      if (!tabId) {
        return;
      }
      const { tabs, activeTabId: current, setActiveTab } =
        useWorkspaceTabsStore.getState();
      if (tabId === current) {
        return;
      }
      if (tabId === HOME_ENTRY) {
        restoring.current = HOME_ENTRY;
        openProjectHome();
        return;
      }
      if (!tabs.some((tab) => tab.id === tabId)) {
        window.history.back();
        return;
      }
      restoring.current = tabId;
      setActiveTab(tabId);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [enabled, openProjectHome]);
};
