import React, {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent
} from "react";
import { useTranslation } from "react-i18next";
import { useMediaQuery } from "../../hooks/useMediaQuery";

import {
  dropTargetIndex,
  isTabInScope,
  useWorkspaceTabsStore,
  type WorkspaceTab
} from "../../stores/WorkspaceTabsStore";
import { useWorkflowManagerStore } from "../../contexts/WorkflowManagerContext";
import { tabCanRename } from "./tabRename";
import { useRenameDocument } from "../../hooks/useRenameDocument";
import { useWorkspaceDocumentClose } from "../../hooks/useWorkspaceDocumentClose";
import { HEADER_HEIGHT, TOOLBAR_WIDTH } from "../../config/constants";
import { AddOutlinedIcon } from "@nodetool-ai/ui/icons";

import { EditorButton, ToolbarIconButton, Tooltip } from "../ui_primitives";
import NotificationButton from "../panels/NotificationButton";
import SettingsHeaderButton from "../panels/SettingsHeaderButton";
import OpenMenu from "./OpenMenu";
import { useNewTabMenuStore } from "../../stores/NewTabMenuStore";
import WorkspaceTabItem from "./WorkspaceTabItem";
import { useMobileBackNavigation } from "./useMobileBackNavigation";
import MobileRailLauncher from "../panels/MobileRailLauncher";
import ProjectSelector from "../projects/ProjectSelector";
import { ActivityIndicator } from "../../editor_host/timeline/components/ActivityIndicator";
import { tabDisplayTitle } from "./tabTypeIdentity";
import "./WorkspaceTabBar.css";

const TABBAR_STYLE = {
  "--workspace-header-height": `${HEADER_HEIGHT}px`,
  "--workspace-toolbar-width": `${TOOLBAR_WIDTH}px`
} as CSSProperties;

const WorkspaceTabBar = React.memo(function WorkspaceTabBar() {
  const { t } = useTranslation();
  const isMobile = useMediaQuery((t) => t.breakpoints.down("sm"));
  useMobileBackNavigation(isMobile);
  const tabs = useWorkspaceTabsStore((state) => state.tabs);
  const activeTabId = useWorkspaceTabsStore((state) => state.activeTabId);
  const setActiveTab = useWorkspaceTabsStore((state) => state.setActiveTab);
  const {
    closeDocument: handleClose,
    closeOtherDocuments: handleCloseOthers,
    closeAllDocuments: handleCloseAll
  } = useWorkspaceDocumentClose();
  const moveTab = useWorkspaceTabsStore((state) => state.moveTab);
  const renameDocument = useRenameDocument();

  const workflowManagerStore = useWorkflowManagerStore();

  const activeProjectId = useWorkspaceTabsStore(
    (state) => state.activeProjectId
  );
  const visibleTabs = useMemo(
    () =>
      tabs.filter(
        (tab) =>
          tab.type !== "project-new" && isTabInScope(tab, activeProjectId)
      ),
    [activeProjectId, tabs]
  );

  const activeTab = useMemo(
    () => tabs.find((tab) => tab.id === activeTabId) ?? null,
    [tabs, activeTabId]
  );
  const homeIsActive = !activeTab || activeTab.type === "project-new";

  const newTabButtonRef = useRef<HTMLButtonElement>(null);
  const tabsRef = useRef<HTMLDivElement>(null);

  // The strip hides its scrollbar, so a tab opened past its right edge was
  // active but out of sight. Bring the active tab into view whenever it or the
  // number of tabs changes.
  useEffect(() => {
    const active = tabsRef.current?.querySelector<HTMLElement>(".tab.active");
    if (active && typeof active.scrollIntoView === "function") {
      active.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }, [activeTabId, tabs.length]);
  // In a store so Home's getting-started checklist can open the same menu.
  const menuOpen = useNewTabMenuStore((state) => state.open);
  const setMenuOpen = useNewTabMenuStore((state) => state.setOpen);
  const toggleMenu = useNewTabMenuStore((state) => state.toggle);
  const [editingTabId, setEditingTabId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{
    id: string;
    position: "left" | "right";
  } | null>(null);

  const syncWorkflowOrderFromTabs = useCallback(() => {
    const tabOrder = useWorkspaceTabsStore
      .getState()
      .tabs.filter((tab) => tab.type === "workflow")
      .map((tab) => tab.ref);

    let manager = workflowManagerStore.getState();
    for (let targetIdx = 0; targetIdx < tabOrder.length; targetIdx++) {
      const wantId = tabOrder[targetIdx];
      const currentIdx = manager.openWorkflows.findIndex(
        (wf) => wf.id === wantId
      );
      if (currentIdx !== targetIdx && currentIdx !== -1) {
        manager.reorderWorkflows(currentIdx, targetIdx);
        manager = workflowManagerStore.getState();
      }
    }
  }, [workflowManagerStore]);

  const handleDragStart = useCallback(
    (event: DragEvent<HTMLDivElement>, tabId: string) => {
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/plain", tabId);
    },
    []
  );

  const handleDragOver = useCallback(
    (event: DragEvent<HTMLDivElement>, tab: WorkspaceTab) => {
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      const rect = event.currentTarget.getBoundingClientRect();
      const position =
        event.clientX < rect.left + rect.width / 2 ? "left" : "right";
      setDropTarget({ id: tab.id, position });
    },
    []
  );

  const handleDragLeave = useCallback((event: DragEvent<HTMLDivElement>) => {
    const related = event.relatedTarget as Node | null;
    if (!related || !event.currentTarget.contains(related)) {
      setDropTarget(null);
    }
  }, []);

  const handleDrop = useCallback(
    (event: DragEvent<HTMLDivElement>, targetTab: WorkspaceTab) => {
      event.preventDefault();
      const sourceTabId = event.dataTransfer.getData("text/plain");
      if (!sourceTabId || sourceTabId === targetTab.id) {
        setDropTarget(null);
        return;
      }

      const rect = event.currentTarget.getBoundingClientRect();
      const position =
        event.clientX < rect.left + rect.width / 2 ? "left" : "right";

      const currentTabs = useWorkspaceTabsStore.getState().tabs;
      const toIndex = dropTargetIndex(
        currentTabs,
        sourceTabId,
        targetTab.id,
        position
      );
      if (toIndex === null) {
        setDropTarget(null);
        return;
      }

      moveTab(sourceTabId, toIndex);

      const sourceTab = currentTabs.find((tab) => tab.id === sourceTabId);
      if (sourceTab?.type === "workflow") {
        syncWorkflowOrderFromTabs();
      }

      setDropTarget(null);
    },
    [moveTab, syncWorkflowOrderFromTabs]
  );

  const commitRename = useCallback(
    async (tab: WorkspaceTab, newName: string) => {
      setEditingTabId(null);
      await renameDocument(
        { type: tab.type, ref: tab.ref, currentName: tab.title },
        newName
      );
    },
    [renameDocument]
  );

  const handleBeginRename = useCallback(
    (tab: WorkspaceTab) => {
      setActiveTab(tab.id);
      setEditingTabId(tab.id);
    },
    [setActiveTab]
  );

  const handleCancelRename = useCallback(() => setEditingTabId(null), []);

  // Phones render a crisp 32px primary "+" pill inside a 44px touch target on
  // the right of the single header row.
  const mobileNewTabButton = (
    <ToolbarIconButton
      ref={newTabButtonRef}
      nodrag={false}
      className="mobile-new-tab"
      ariaLabel={t("i18n-next51.tabBar.openOrCreateTab")}
      aria-haspopup="menu"
      aria-expanded={menuOpen}
      onClick={toggleMenu}
    >
      <span className="mobile-new-tab-pill" aria-hidden>
        <AddOutlinedIcon aria-hidden />
      </span>
    </ToolbarIconButton>
  );

  const openMenu = (
    <OpenMenu
      anchorEl={newTabButtonRef.current}
      open={menuOpen}
      onClose={() => setMenuOpen(false)}
    />
  );

  if (isMobile) {
    // Phones render one balanced header row: Browse on the left (which hosts
    // project switching and navigation), the active title in the center, and
    // "+" plus app actions on the right.
    const mobileTitle = activeTab
      ? tabDisplayTitle(activeTab, t)
      : homeIsActive
        ? t("pass3_32.projects.home.homeTab", "Home")
        : "";

    return (
      <div className="workspace-tabbar is-mobile" style={TABBAR_STYLE}>
        <div className="mobile-row">
          <MobileRailLauncher />
          <div className="mobile-title-slot">
            <span className="mobile-title" title={mobileTitle}>
              {mobileTitle}
            </span>
          </div>
          <div className="right-actions">
            {mobileNewTabButton}
            <ActivityIndicator />
            <NotificationButton />
            <SettingsHeaderButton />
          </div>
        </div>
        {openMenu}
      </div>
    );
  }

  return (
    <div className="workspace-tabbar" style={TABBAR_STYLE}>
      <ProjectSelector />
      <div className="tabs" ref={tabsRef}>
        {visibleTabs.map((tab) => (
          <Fragment key={tab.id}>
            <WorkspaceTabItem
              tab={tab}
              isActive={tab.id === activeTabId}
              isEditing={editingTabId === tab.id}
              canRename={tabCanRename(tab.type)}
              dropPosition={
                dropTarget?.id === tab.id ? dropTarget.position : null
              }
              onActivate={setActiveTab}
              onBeginRename={handleBeginRename}
              onClose={handleClose}
              onCloseOthers={handleCloseOthers}
              onCloseAll={handleCloseAll}
              onDragStart={handleDragStart}
              onDragOver={handleDragOver}
              onDragLeave={handleDragLeave}
              onDrop={handleDrop}
              onCommitRename={commitRename}
              onCancelRename={handleCancelRename}
            />
          </Fragment>
        ))}
      </div>
      <Tooltip title={t("i18n-next51.tabBar.openOrCreateTab")}>
        <EditorButton
          ref={newTabButtonRef}
          variant="outlined"
          color="inherit"
          density="compact"
          startIcon={<AddOutlinedIcon />}
          className={`new-tab-icon${menuOpen ? " is-open" : ""}`}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={toggleMenu}
        >
          {t("portal.documentsPage.newDocument", "New")}
        </EditorButton>
      </Tooltip>
      <div className="tabbar-spacer" />

      {openMenu}

      <div className="right-actions">
        <ActivityIndicator />
        <NotificationButton />
        <SettingsHeaderButton />
      </div>
    </div>
  );
});

export default WorkspaceTabBar;
