/** @jsxImportSource @emotion/react */
import { css } from "@emotion/react";
import React, {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent
} from "react";
import { useTranslation } from "react-i18next";
import { useMediaQuery } from "@mui/material";
import { useTheme } from "@mui/material/styles";
import type { Theme } from "@mui/material/styles";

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
import AddOutlinedIcon from "@mui/icons-material/AddOutlined";
import ArrowBackOutlinedIcon from "@mui/icons-material/ArrowBackOutlined";
import { useSettingsStore } from "../../stores/SettingsStore";
import { useOpenNewProjectTab } from "../../hooks/useProjects";
import { showWorkbenchChrome } from "./workbenchLayout";

import {
  BORDER_RADIUS,
  CONTROL,
  EditorButton,
  FONT_WEIGHT,
  focusRing,
  MOTION,
  reducedMotion,
  SPACING,
  Tooltip,
  TYPOGRAPHY,
  getSpacingPx,
  ICON_SIZE
} from "../ui_primitives";
import NotificationButton from "../panels/NotificationButton";
import SettingsHeaderButton from "../panels/SettingsHeaderButton";
import OpenMenu from "./OpenMenu";
import { useNewTabMenuStore } from "../../stores/NewTabMenuStore";
import WorkspaceTabItem from "./WorkspaceTabItem";
import { useMobileBackNavigation } from "./useMobileBackNavigation";
import MobileRailLauncher from "../panels/MobileRailLauncher";
import ProjectSelector from "../projects/ProjectSelector";
import { ActivityIndicator } from "../timeline/ActivityIndicator";
import { tabDisplayTitle } from "./tabTypeIdentity";

const styles = (theme: Theme) =>
  css({
    display: "flex",
    alignItems: "stretch",
    height: `${HEADER_HEIGHT}px`,
    flexShrink: 0,
    // Clear the full-height left rail (PanelLeft) which now runs to top 0.
    paddingLeft: `${TOOLBAR_WIDTH}px`,
    backgroundColor: theme.vars.palette.c_app_header,
    borderBottom: `1px solid ${theme.vars.palette.divider}`,
    WebkitAppRegion: "drag",
    userSelect: "none",

    // The strip takes only the width its tabs need, so the new-tab button
    // follows the last tab. The spacer after it keeps the window draggable.
    "& .tabs": {
      flex: "0 1 auto",
      minWidth: 0,
      display: "flex",
      flexWrap: "nowrap",
      alignItems: "stretch",
      overflowX: "auto",
      overflowY: "hidden",
      scrollbarWidth: "none",
      msOverflowStyle: "none",
      "&::-webkit-scrollbar": { display: "none" }
    },

    "& .tab": {
      WebkitAppRegion: "no-drag",
      display: "flex",
      alignItems: "center",
      gap: getSpacingPx(SPACING.sm),
      // Tabs narrow before the strip scrolls, so more of them stay in view.
      minWidth: "96px",
      maxWidth: "220px",
      flex: "0 1 auto",
      padding: `0 ${getSpacingPx(SPACING.lg)}`,
      cursor: "pointer",
      color: theme.vars.palette.text.secondary,
      borderRight: `1px solid ${theme.vars.palette.divider}`,
      fontSize: "var(--fontSizeSmall)",
      transition: `color ${MOTION.fast}, background-color ${MOTION.fast}`,
      "&:hover": {
        color: theme.vars.palette.text.primary,
        backgroundColor: theme.vars.palette.c_overlay_subtle
      },
      "&.active": {
        color: theme.vars.palette.text.primary,
        backgroundColor: "var(--c_editor_bg_color)",
        boxShadow: `inset 0 -2px 0 ${theme.vars.palette.primary.main}`
      },
      "&.is-home": {
        minWidth: 0,
        padding: `0 ${getSpacingPx(SPACING.lg)}`
      },
      "&.drop-target-left": {
        boxShadow: `inset 2px 0 0 ${theme.vars.palette.primary.main}`
      },
      "&.drop-target-right": {
        boxShadow: `inset -2px 0 0 ${theme.vars.palette.primary.main}`
      }
    },

    "& .tab-input": {
      flex: 1,
      minWidth: 0,
      background: "transparent",
      border: "none",
      color: "inherit",
      padding: 0,
      fontSize: "inherit",
      width: "100%",
      outline: "none",
      borderRadius: BORDER_RADIUS.sm,
      "&:focus-visible": focusRing(theme, 2)
    },

    // Every tab-bar control draws the shared inset keyboard ring; the strip
    // scrolls, so a ring outside the box would be clipped.
    "& .tab:focus-visible, & .new-tab:focus-visible":
      focusRing(theme),

    "& .glyph": { flexShrink: 0, fontSize: "var(--fontSizeSmall)" },
    "& .tab-name": {
      flex: 1,
      overflow: "hidden",
      textOverflow: "ellipsis",
      whiteSpace: "nowrap",
      minWidth: 0
    },
    "& .tab-close": {
      flexShrink: 0,
      width: "16px",
      height: "16px",
      minWidth: "16px",
      padding: 0,
      color: theme.vars.palette.text.disabled,
      "&:hover": {
        color: theme.vars.palette.text.primary,
        backgroundColor: theme.vars.palette.c_overlay
      },
      "& .MuiSvgIcon-root": {
        width: "14px",
        height: "14px",
        fontSize: ICON_SIZE.sm
      }
    },

    "& .new-tab": {
      WebkitAppRegion: "no-drag",
      flexShrink: 0,
      display: "flex",
      alignItems: "center",
      gap: getSpacingPx(SPACING.sm),
      padding: `0 ${getSpacingPx(SPACING.xl)}`,
      border: "none",
      borderRight: `1px solid ${theme.vars.palette.divider}`,
      background: "transparent",
      color: theme.vars.palette.text.secondary,
      cursor: "pointer",
      fontSize: "var(--fontSizeSmall)",
      fontWeight: 500,
      whiteSpace: "nowrap",
      transition: `color ${MOTION.fast}, background-color ${MOTION.fast}`,
      "& .new-tab-plus": {
        fontSize: "var(--fontSizeNormal)",
        lineHeight: 1
      },
      "& .new-tab-caret": {
        fontSize: "var(--fontSizeSmall)",
        marginLeft: getSpacingPx(SPACING.micro),
        opacity: 0.75,
        lineHeight: 1
      },
      "&:hover": {
        color: theme.vars.palette.text.primary,
        backgroundColor: theme.vars.palette.action.hover
      }
    },

    "& .new-tab-icon": {
      WebkitAppRegion: "no-drag",
      flexShrink: 0,
      alignSelf: "center",
      margin: `0 ${getSpacingPx(SPACING.xs)}`
    },

    "& .simple-header-title": {
      WebkitAppRegion: "no-drag",
      display: "flex",
      alignItems: "center",
      gap: getSpacingPx(SPACING.xs),
      minWidth: 0,
      padding: `0 ${getSpacingPx(SPACING.md)}`,
      color: theme.vars.palette.text.primary,
      fontSize: "var(--fontSizeSmall)",
      fontWeight: FONT_WEIGHT.medium,
      overflow: "hidden",
      textOverflow: "ellipsis",
      whiteSpace: "nowrap"
    },

    "& .tabbar-spacer": {
      flex: 1,
      minWidth: getSpacingPx(SPACING.xl)
    },

    "& .right-actions": {
      WebkitAppRegion: "no-drag",
      display: "flex",
      alignItems: "center",
      flexShrink: 0,
      gap: getSpacingPx(SPACING.xs),
      paddingRight: getSpacingPx(SPACING.xs),
      "& .MuiIconButton-root": {
        minWidth: `${CONTROL.height.sm}px`,
        width: `${CONTROL.height.sm}px`,
        height: `${CONTROL.height.sm}px`,
        padding: 0,
        color: theme.vars.palette.text.secondary,
        borderRadius: BORDER_RADIUS.md,
        "&:hover": {
          color: theme.vars.palette.text.primary,
          backgroundColor: theme.vars.palette.action.hover
        },
        "&.Mui-focusVisible": focusRing(theme)
      },
      "& svg, & .MuiSvgIcon-root": {
        width: "16px",
        height: "16px",
        fontSize: ICON_SIZE.sm
      }
    },

    // Mobile: no left rail to clear. One balanced 48px header row holds the
    // Browse launcher on the left, the truncated active title cleanly aligned
    // beside it, and a crisp 32px visual + pill (inside a 44px touch target)
    // plus compact app actions on the right.
    "&.is-mobile": {
      height: "auto",
      flexDirection: "column",
      paddingLeft: 0,
      "& .mobile-row": {
        display: "flex",
        alignItems: "center",
        gap: getSpacingPx(SPACING.xs),
        minWidth: 0,
        height: "48px",
        padding: `0 ${getSpacingPx(SPACING.sm)}`
      },
      "& .mobile-title-slot": {
        flex: 1,
        minWidth: 0,
        display: "flex",
        alignItems: "center",
        justifyContent: "flex-start",
        gap: getSpacingPx(SPACING.xs),
        padding: `0 ${getSpacingPx(SPACING.xs)}`
      },
      "& .mobile-title": {
        ...TYPOGRAPHY.sans.label,
        fontWeight: FONT_WEIGHT.semibold,
        color: theme.vars.palette.text.primary,
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
        minWidth: 0
      },
      "& .mobile-new-tab": {
        WebkitAppRegion: "no-drag",
        flexShrink: 0,
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        width: `${CONTROL.height.xl}px`,
        height: `${CONTROL.height.xl}px`,
        padding: 0,
        border: "none",
        borderRadius: BORDER_RADIUS.md,
        backgroundColor: "transparent",
        cursor: "pointer",
        "&:hover .mobile-new-tab-pill": {
          backgroundColor: theme.vars.palette.primary.dark
        },
        "&:focus-visible": {
          outline: "none",
          "& .mobile-new-tab-pill": focusRing(theme)
        }
      },
      "& .mobile-new-tab-pill": {
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        width: `${CONTROL.height.md}px`,
        height: `${CONTROL.height.md}px`,
        borderRadius: BORDER_RADIUS.md,
        backgroundColor: theme.vars.palette.primary.main,
        color: theme.vars.palette.primary.contrastText,
        transition: `background-color ${MOTION.fast}`,
        ...reducedMotion({ transition: MOTION.none }),
        "& svg, & .MuiSvgIcon-root": {
          width: `${ICON_SIZE.sm}px`,
          height: `${ICON_SIZE.sm}px`,
          fontSize: ICON_SIZE.sm
        }
      },
      "& .right-actions": {
        gap: 0,
        paddingRight: 0,
        "& .MuiIconButton-root": {
          minWidth: `${CONTROL.height.xl}px`,
          width: `${CONTROL.height.xl}px`,
          height: `${CONTROL.height.xl}px`,
          borderRadius: BORDER_RADIUS.md
        },
        "& svg, & .MuiSvgIcon-root": {
          width: `${ICON_SIZE.md}px`,
          height: `${ICON_SIZE.md}px`,
          fontSize: ICON_SIZE.md
        }
      }
    }
  });

const WorkspaceTabBar = React.memo(function WorkspaceTabBar() {
  const { t } = useTranslation();
  const theme = useTheme();
  const tabBarStyles = useMemo(() => styles(theme), [theme]);
  const isMobile = useMediaQuery(theme.breakpoints.down("sm"));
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
    <button
      ref={newTabButtonRef}
      type="button"
      className="mobile-new-tab"
      aria-label={t("i18n-next51.tabBar.openOrCreateTab")}
      aria-haspopup="menu"
      aria-expanded={menuOpen}
      onClick={toggleMenu}
    >
      <span className="mobile-new-tab-pill" aria-hidden>
        <AddOutlinedIcon aria-hidden />
      </span>
    </button>
  );

  const openMenu = (
    <OpenMenu
      anchorEl={newTabButtonRef.current}
      open={menuOpen}
      onClose={() => setMenuOpen(false)}
    />
  );

  const workbenchLayout = useSettingsStore(
    (state) => state.settings.workbenchLayout
  );
  const openProjectHome = useOpenNewProjectTab();
  const showTabs = showWorkbenchChrome(workbenchLayout, activeTab);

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
      <div css={tabBarStyles} className="workspace-tabbar is-mobile">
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
    <div
      css={tabBarStyles}
      className="workspace-tabbar"
    >
      <ProjectSelector />
      {showTabs ? (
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
      ) : (
        activeTab && (
          <div className="simple-header-title">
            <EditorButton
              variant="text"
              color="inherit"
              density="compact"
              startIcon={<ArrowBackOutlinedIcon />}
              onClick={() => openProjectHome()}
              sx={{ flexShrink: 0 }}
            >
              {t("pass3_32.projects.home.homeTab", "Home")}
            </EditorButton>
            <span className="tab-name" title={tabDisplayTitle(activeTab, t)}>
              {tabDisplayTitle(activeTab, t)}
            </span>
          </div>
        )
      )}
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
          sx={(theme) => ({
            px: SPACING.md,
            height: CONTROL.height.sm,
            minHeight: CONTROL.height.sm,
            borderRadius: BORDER_RADIUS.md,
            borderColor: menuOpen
              ? theme.vars.palette.primary.main
              : theme.vars.palette.divider,
            color: theme.vars.palette.text.primary,
            backgroundColor: menuOpen
              ? `rgba(${theme.vars.palette.primary.mainChannel} / 0.16)`
              : theme.vars.palette.background.paper,
            "&:hover": {
              color: theme.vars.palette.text.primary,
              borderColor: menuOpen
                ? theme.vars.palette.primary.main
                : theme.vars.palette.text.disabled,
              backgroundColor: menuOpen
                ? `rgba(${theme.vars.palette.primary.mainChannel} / 0.22)`
                : theme.vars.palette.action.hover
            }
          })}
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
