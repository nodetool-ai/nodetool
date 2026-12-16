/** @jsxImportSource @emotion/react */
import { css } from "@emotion/react";
import { useTheme } from "@mui/material/styles";
import type { Theme } from "@mui/material/styles";
import { useMediaQuery } from "@mui/material";
import AddOutlinedIcon from "@mui/icons-material/AddOutlined";
import ArrowBackOutlinedIcon from "@mui/icons-material/ArrowBackOutlined";
import ChevronRightOutlinedIcon from "@mui/icons-material/ChevronRightOutlined";
import ExpandMoreOutlinedIcon from "@mui/icons-material/ExpandMoreOutlined";
import FullscreenOutlinedIcon from "@mui/icons-material/FullscreenOutlined";
import HomeOutlinedIcon from "@mui/icons-material/HomeOutlined";
import MenuOutlinedIcon from "@mui/icons-material/MenuOutlined";
import { memo, useCallback, useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/react/shallow";

import {
  BORDER_RADIUS,
  Box,
  Caption,
  CONTROL,
  Divider,
  EditorButton,
  FieldDensityContext,
  FlexColumn,
  FlexRow,
  FONT_WEIGHT,
  ICON_SIZE,
  ListGroup,
  ListItemRow,
  MOTION,
  MobileBottomSheet,
  PanelHeader,
  ResizeHandle,
  SHADOW,
  SPACING,
  ScrollArea,
  SectionHeader,
  StatusDot,
  ToggleGroup,
  ToggleOption,
  ToolbarIconButton,
  Z_INDEX,
  getSpacingPx,
  reducedMotion,
  thinScrollbarStyles
} from "../ui_primitives";
import {
  useResizePanel,
  PANEL_MIN_SIZE,
  PANEL_MAX_SIZE
} from "../../hooks/handlers/useResizePanel";
import { useProjectFolder } from "../../hooks/useProjectFolder";
import {
  useOpenNewProjectTab,
  useOpenProject,
  useProjects
} from "../../hooks/useProjects";
import isEqual from "../../utils/isEqual";
import AssetGrid from "../assets/AssetGrid";
import {
  ALL_PROJECTS,
  AssetGridStoreProvider,
  LIBRARY_ASSET_GRID_STORE_KEY,
  syncLibraryFiltersToFullscreen,
  useAssetGridStore
} from "../../stores/AssetGridStore";
import useGlobalChatStore from "../../stores/GlobalChatStore";
import { useNotificationStore } from "../../stores/NotificationStore";
import HidePanelOnAssetOpen from "./HidePanelOnAssetOpen";
import SkillListPanel from "../skills/SkillListPanel";
import ChatListPanel from "../chat/ChatListPanel";
import QuickAccessSidebar from "../node_menu/QuickAccessSidebar";
import NodeLibrary from "../node_menu/NodeLibrary";
import AppShortcuts from "./AppShortcuts";
import MorePanel from "./MorePanel";
import { useAppMenuActions } from "./useAppMenuActions";
import WorkspaceTree from "../workspaces/WorkspaceTree";
import { ProjectFolderNoticeById } from "../projects/ProjectFolderNotice";
import NewProjectDialog from "../projects/NewProjectDialog";
import {
  LeftPanelView,
  NodeCategoryId,
  usePanelStore
} from "../../stores/PanelStore";
import {
  LOOSE_PROJECT_ID,
  useWorkspaceTabsStore
} from "../../stores/WorkspaceTabsStore";
import { useAuth } from "../../stores/useAuth";
import { useSettingsStore } from "../../stores/SettingsStore";
import { PAGE_TAB_TITLES } from "../workspace/pageTabs";
import { openPageTab } from "../workspace/openPageTab";
import {
  isWorkbenchOnlyLeftPanelView,
  LEFT_PANEL_CATEGORY_TRANSLATION_KEYS,
  RAIL_VIEW_LABEL_KEYS,
  WORKBENCH_ONLY_LEFT_PANEL_VIEWS,
  getTopLevelCategory
} from "../../config/quickAccessCategories";
import { ContextMenuProvider } from "../../providers/ContextMenuProvider";
import ContextMenus from "../context_menus/ContextMenus";
import {
  TOOLBAR_WIDTH,
  LEFT_PANEL_MIN_DRAWER_WIDTH,
  NODES_MIN_DRAWER_WIDTH,
  effectiveLeftDrawerWidth
} from "../../config/constants";

const HEADER_HEIGHT = 77;
const HEADER_HEIGHT_MOBILE = 40;

const WORKFLOW_EDIT_ONLY_VIEWS: readonly LeftPanelView[] = [
  "nodes",
  "settings",
  "history",
  "favorites"
];
const EMPTY_LEFT_PANEL_VIEWS: readonly LeftPanelView[] = [];

/**
 * Views that open workspace page tabs (or were superseded) instead of living
 * inside the left drawer. Persisted sessions carrying one of these fall back
 * to Files; Chats, Library, Files, More, Skills and contextual Nodes stay in
 * the drawer.
 */
const TAB_ONLY_OR_LEGACY_VIEWS: ReadonlySet<LeftPanelView> = new Set([
  "examples",
  "apps",
  "workflows",
  "storyboards",
  "entities",
  "documents",
  "sketches",
  "timelines",
  "scripts",
  "jsscripts",
  "settings",
  "history",
  "favorites"
]);

const isWorkflowEditOnlyView = (view: string): view is LeftPanelView =>
  (WORKFLOW_EDIT_ONLY_VIEWS as readonly string[]).includes(view);

const categoryLabel = (
  id: LeftPanelView,
  fallback: string,
  t: ReturnType<typeof useTranslation>["t"]
): string => {
  const railKey = RAIL_VIEW_LABEL_KEYS[id];
  if (railKey) {
    return t(`simple_entry.rail.${railKey}`, { defaultValue: fallback });
  }
  const key = LEFT_PANEL_CATEGORY_TRANSLATION_KEYS[id];
  return key
    ? t(`i18n-cont-panels-12.left.categories.${key}`, {
        defaultValue: fallback
      })
    : fallback;
};

const categoryDescription = (
  id: LeftPanelView,
  fallback: string,
  t: ReturnType<typeof useTranslation>["t"]
): string => {
  const key = LEFT_PANEL_CATEGORY_TRANSLATION_KEYS[id];
  return key
    ? t(`i18n-cont-panels-12.left.categoryDescriptions.${key}`, {
        defaultValue: fallback
      })
    : fallback;
};

const styles = (
  theme: Theme,
  hasHeader: boolean = true,
  isMobile: boolean = false,
  drawerVisible: boolean = true,
  isDragging: boolean = false
) => {
  const headerHeight = hasHeader
    ? isMobile
      ? HEADER_HEIGHT_MOBILE
      : HEADER_HEIGHT
    : 0;
  return css({
    position: "fixed",
    left: 0,
    // In the workspace shell the rail runs full-height (top 0) with the top
    // bar inset to its right. Legacy layouts have no var and keep their offset.
    top: `var(--workspace-rail-top, ${headerHeight}px)`,
    height: `calc(100vh - var(--workspace-rail-top, ${headerHeight}px))`,
    display: "flex",
    flexDirection: "row",
    zIndex: theme.zIndex.appBar,
    // The container is a full-height positioning shell. Its transparent box
    // overlaps the tab bar's empty strip above the drawer (the drawer's
    // marginTop), so it must not capture clicks — only its real children do.
    pointerEvents: "none",

    ".drawer-content": {
      pointerEvents: drawerVisible ? "auto" : "none",
      position: "relative",
      zIndex: Z_INDEX.base,
      // Starts under the workspace app bar; legacy layouts keep 40px.
      marginTop: `var(--workspace-header-height, ${getSpacingPx(10)})`,
      height: "calc(100% - var(--workspace-header-height, 40px))",
      backgroundColor: theme.vars.palette.background.paper,
      borderRight: `1px solid ${theme.vars.palette.divider}`,
      boxShadow: SHADOW(theme).panelLeft,
      overflow: "hidden",
      display: "flex",
      flexDirection: "column",
      transform: drawerVisible ? "translateX(0)" : "translateX(-100%)",
      opacity: drawerVisible ? 1 : 0,
      transition: isDragging
        ? "none"
        : `transform ${MOTION.slow}, opacity ${MOTION.slow}`,
      ...reducedMotion({ transition: MOTION.none }),
      willChange: "transform, opacity"
    },

    ".vertical-toolbar": {
      pointerEvents: "auto",
      width: `${TOOLBAR_WIDTH}px`,
      flexShrink: 0,
      display: "flex",
      flexDirection: "column",
      gap: getSpacingPx(SPACING.md),
      // Transform on `.drawer-content` creates a stacking context that paints
      // above in-flow siblings. Position the rail so the drawer slides behind it.
      position: "relative",
      zIndex: Z_INDEX.raised,
      backgroundColor: theme.vars.palette.background.paper,
      borderRight: `1px solid ${theme.vars.palette.divider}`,
      paddingTop: getSpacingPx(SPACING.md),
      paddingBottom: getSpacingPx(SPACING.md),

      "& .quick-access-top": {
        flex: 1,
        minHeight: 0,
        paddingInline: getSpacingPx(SPACING.xs),
        overflowX: "hidden",
        overflowY: "auto",
        ...thinScrollbarStyles(theme)
      },

      // Keep the open drawer visually distinct (neutral filled cue + right-edge
      // drawer bar) while preserving the active page's primary highlight.
      "&[data-drawer-open='true'] .quick-access-top .rail-button.active": {
        color: theme.vars.palette.text.primary,
        "& .rail-button-icon": {
          backgroundColor: theme.vars.palette.action.selected,
          color: theme.vars.palette.text.primary,
          boxShadow: `inset -2px 0 0 ${theme.vars.palette.primary.main}`
        }
      },
      "&[data-active-page='documents'] .quick-access-top [data-rail-view='documents'] .rail-button, &[data-active-page='entities'] .quick-access-top [data-rail-view='entities'] .rail-button":
        {
          color: theme.vars.palette.text.primary,
          "& .rail-button-icon": {
            color: theme.vars.palette.primary.light,
            backgroundColor: `rgba(${theme.vars.palette.primary.mainChannel} / 0.22)`,
            boxShadow: "none"
          },
          "& .rail-button-label": {
            fontWeight: FONT_WEIGHT.medium
          }
        }
    },

    ".panel-inner-content": {
      display: "flex",
      flex: 1,
      height: "100%",
      overflow: "hidden",
      padding: isMobile ? 0 : `0 ${getSpacingPx(SPACING.lg)}`
    },
    // Panel headers run edge to edge so their divider meets the drawer borders,
    // while the title stays aligned with the padded content below.
    ".panel-inner-content .panel-header": {
      marginInline: isMobile ? 0 : `calc(-1 * ${getSpacingPx(SPACING.lg)})`,
      width: isMobile ? "100%" : `calc(100% + 2 * ${getSpacingPx(SPACING.lg)})`
    },
    // The node library manages its own internal spacing and its info strip
    // bleeds to the panel borders, so it forgoes the shared horizontal padding.
    "&.is-nodes .panel-inner-content": {
      padding: 0
    },
    "&.is-nodes .panel-inner-content .panel-header": {
      marginInline: 0,
      width: "100%"
    }
  });
};

const VerticalToolbar = memo(function VerticalToolbar({
  activeView,
  activeRailTab,
  onViewChange,
  hiddenViews,
  showAppShortcuts = false
}: {
  activeView: LeftPanelView;
  activeRailTab: LeftPanelView | "";
  onViewChange: (view: LeftPanelView) => void;
  hiddenViews: readonly LeftPanelView[];
  /** App-wide shortcuts and menu events, owned by the workspace shell. */
  showAppShortcuts?: boolean;
}) {
  const panelVisible = usePanelStore((state) => state.panel.isVisible);

  // Drawer rail items receive `aria-pressed="true"` when panelVisible is true
  // and that drawer is open; `data-active-page` keeps the active page
  // (Documents / References) visibly highlighted simultaneously.
  const renderedActive: LeftPanelView | "" = panelVisible
    ? activeView
    : activeRailTab;

  return (
    <div
      className="vertical-toolbar"
      data-active-page={activeRailTab || undefined}
      data-drawer-open={panelVisible ? "true" : undefined}
    >
      {showAppShortcuts && <AppShortcuts />}
      <QuickAccessSidebar
        activeCategory={renderedActive}
        onCategoryClick={onViewChange}
        hiddenViews={hiddenViews}
      />
    </div>
  );
});

/**
 * Scoped body for the Library drawer: defaults to the active project through
 * the grid store's project filter and places the compact
 * `This project | All projects` toggle inline on Row 1 (`PanelHeader`) on
 * desktop so the entire drawer header stays to 2 crisp rows.
 */
const LibraryDrawerBody = memo(function LibraryDrawerBody({
  isMobile,
  description,
  isFullscreenActive,
  onFullscreenClick,
  onClose
}: {
  readonly isMobile: boolean;
  readonly description: string;
  readonly isFullscreenActive: boolean;
  readonly onFullscreenClick: () => void;
  readonly onClose: () => void;
}) {
  const { t } = useTranslation();
  const projectFilter = useAssetGridStore((state) => state.projectFilter);
  const setProjectFilter = useAssetGridStore((state) => state.setProjectFilter);
  const isAllProjects = projectFilter === ALL_PROJECTS;

  const handleScopeChange = useCallback(
    (_event: React.MouseEvent<HTMLElement>, next: string | null) => {
      if (next === "all") {
        setProjectFilter(ALL_PROJECTS);
      } else if (next === "project") {
        setProjectFilter(null);
      }
    },
    [setProjectFilter]
  );

  const scopeToggle = (
    <ToggleGroup
      segmented
      exclusive
      fullWidth={isMobile}
      value={isAllProjects ? "all" : "project"}
      onChange={handleScopeChange}
      aria-label={t("i18n-cont-panels-12.left.libraryScope", "Library scope")}
      sx={(theme) => ({
        height: isMobile ? undefined : CONTROL.height.sm,
        borderRadius: BORDER_RADIUS.md,
        flexShrink: 0,
        "& .MuiToggleButton-root": isMobile
          ? undefined
          : {
              px: SPACING.xs,
              fontSize: "var(--fontSizeSmaller)",
              whiteSpace: "nowrap"
            },
        "& .MuiToggleButton-root.Mui-selected": {
          backgroundColor: `rgba(${theme.vars.palette.primary.mainChannel} / 0.22)`,
          color: theme.vars.palette.text.primary,
          fontWeight: FONT_WEIGHT.semibold
        }
      })}
    >
      <ToggleOption value="project">
        {t("i18n-cont-panels-12.left.thisProject", "This project")}
      </ToggleOption>
      <ToggleOption value="all">
        {t(
          "i18n-next43-assets-navigation.projectFilter.allProjects",
          "All projects"
        )}
      </ToggleOption>
    </ToggleGroup>
  );

  return (
    <>
      {isMobile ? (
        <Box sx={{ pt: SPACING.xs, pb: SPACING.xs, flexShrink: 0 }}>
          {scopeToggle}
        </Box>
      ) : (
        <PanelHeader
          title={t("i18n-cont-panels-12.left.library")}
          description={description}
          actions={
            <ToolbarIconButton
              className={isFullscreenActive ? "active" : ""}
              onClick={onFullscreenClick}
              icon={<FullscreenOutlinedIcon />}
              tooltip={t("i18n-cont-panels-12.left.openFullPage")}
              tooltipPlacement="bottom"
              ariaLabel={t("i18n-cont-panels-12.left.openLibraryFullPage")}
            />
          }
          onClose={onClose}
          sx={{
            gap: SPACING.xs,
            "& .panel-header-title": { flexShrink: 0 }
          }}
        >
          {scopeToggle}
        </PanelHeader>
      )}
      {/* The phone sheet unmounts its content when it closes, which would take
          the viewer with it. */}
      {!isMobile && <HidePanelOnAssetOpen />}
      <AssetGrid
        maxItemSize={5}
        isMobile={isMobile}
        compactDrawer
      />
    </>
  );
});

const PanelViewContent = memo(function PanelViewContent({
  activeView,
  activeNodeCategory,
  setActiveNodeCategory,
  handlePanelToggle,
  onViewChange,
  projectId,
  hiddenViews,
  isMobile = false
}: {
  readonly activeView: LeftPanelView;
  readonly activeNodeCategory: NodeCategoryId;
  readonly setActiveNodeCategory: (id: NodeCategoryId) => void;
  readonly handlePanelToggle: (view: LeftPanelView) => void;
  readonly onViewChange: (view: LeftPanelView) => void;
  readonly projectId: string;
  readonly hiddenViews: readonly LeftPanelView[];
  readonly isMobile?: boolean;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const path = useLocation().pathname;
  const { projectName } = useProjectFolder(projectId);
  const setVisibility = usePanelStore((state) => state.setVisibility);
  const setActiveView = usePanelStore((state) => state.setActiveView);
  const closePanel = useCallback(() => setVisibility(false), [setVisibility]);
  const handleBackToMore = useCallback(
    () => setActiveView("more"),
    [setActiveView]
  );
  const activeCategory = getTopLevelCategory(activeView);
  const headlineDescription = categoryDescription(
    activeView,
    activeCategory.description,
    t
  );

  const openTab = useWorkspaceTabsStore((state) => state.openTab);
  const createNewThread = useGlobalChatStore((state) => state.createNewThread);
  const addNotification = useNotificationStore(
    (state) => state.addNotification
  );

  const handleNewChat = useCallback(async () => {
    try {
      const threadId = await createNewThread(undefined, undefined, {
        projectId
      });
      openTab({
        type: "chat",
        ref: threadId,
        mode: "view",
        title: t("i18n-next11.chat.newChat", "New chat"),
        projectId
      });
      if (!path.startsWith("/workspace")) {
        navigate("/workspace");
      }
      setVisibility(false);
    } catch (error) {
      console.error("Failed to create new chat thread:", error);
      addNotification({
        type: "error",
        content: t("i18n-next11.chat.newConversationError")
      });
    }
  }, [
    addNotification,
    createNewThread,
    navigate,
    openTab,
    path,
    projectId,
    setVisibility,
    t
  ]);

  // The asset library is a workspace tab like the other manager pages, not a
  // route of its own.
  const handleFullscreenClick = useCallback(() => {
    syncLibraryFiltersToFullscreen();
    openTab({
      type: "page",
      ref: "assets",
      mode: "view",
      title: PAGE_TAB_TITLES.assets
    });
    navigate("/workspace");
    handlePanelToggle("library");
  }, [openTab, navigate, handlePanelToggle]);

  if (activeView === "nodes") {
    return (
      <NodeLibrary
        activeSubcategory={activeNodeCategory}
        onSubcategoryChange={setActiveNodeCategory}
        onClose={!isMobile ? closePanel : undefined}
        isMobile={isMobile}
      />
    );
  }

  if (activeView === "more") {
    return (
      <MorePanel
        onSelectView={onViewChange}
        hiddenViews={hiddenViews}
        onAppPageAction={closePanel}
        onClose={!isMobile ? closePanel : undefined}
        isMobile={isMobile}
      />
    );
  }

  const chatsTitle = projectName
    ? `${t("i18n-cont-panels-12.left.chats")} · ${projectName}`
    : t("i18n-cont-panels-12.left.chats");
  const filesTitle = projectName
    ? `${t("simple_entry.rail.files", "Files")} · ${projectName}`
    : t("simple_entry.rail.files", "Files");

  return (
    <>
      {activeView === "library" && (
        <FlexColumn
          className="library-container"
          fullWidth
          fullHeight
          sx={{ overflow: "hidden" }}
        >
          <AssetGridStoreProvider persistKey={LIBRARY_ASSET_GRID_STORE_KEY}>
            <LibraryDrawerBody
              isMobile={isMobile}
              description={headlineDescription}
              isFullscreenActive={path === "/assets"}
              onFullscreenClick={handleFullscreenClick}
              onClose={closePanel}
            />
          </AssetGridStoreProvider>
        </FlexColumn>
      )}
      {activeView === "files" && (
        <FlexColumn
          className="project-files-container"
          fullWidth
          fullHeight
          sx={{ overflow: "hidden" }}
        >
          {!isMobile && (
            <PanelHeader
              icon={
                <ToolbarIconButton
                  icon={<ArrowBackOutlinedIcon />}
                  tooltip={t(
                    "i18n-cont-panels-12.left.backToMore",
                    "Back to More"
                  )}
                  ariaLabel={t(
                    "i18n-cont-panels-12.left.backToMore",
                    "Back to More"
                  )}
                  onClick={handleBackToMore}
                  size="small"
                />
              }
              title={filesTitle}
              description={headlineDescription}
              onClose={closePanel}
            />
          )}
          <ProjectFolderNoticeById projectId={projectId} />
          <WorkspaceTree projectId={projectId} />
        </FlexColumn>
      )}
      {activeView === "chats" && (
        <FlexColumn
          className="chat-list-container"
          fullWidth
          fullHeight
          sx={{ overflow: "hidden" }}
        >
          {!isMobile && (
            <PanelHeader
              title={chatsTitle}
              description={headlineDescription}
              onClose={closePanel}
            />
          )}
          <Box sx={{ pt: SPACING.md, flexShrink: 0 }}>
            <EditorButton
              variant="contained"
              density="compact"
              fullWidth
              startIcon={<AddOutlinedIcon />}
              onClick={() => void handleNewChat()}
            >
              {t("i18n-next11.chat.newChat", "New chat")}
            </EditorButton>
          </Box>
          <ChatListPanel projectId={projectId} />
        </FlexColumn>
      )}
      {activeView === "skills" && (
        <FlexColumn
          className="skill-list-container"
          fullWidth
          fullHeight
          sx={{ overflow: "hidden" }}
        >
          {!isMobile && (
            <PanelHeader
              icon={
                <ToolbarIconButton
                  icon={<ArrowBackOutlinedIcon />}
                  tooltip={t(
                    "i18n-cont-panels-12.left.backToMore",
                    "Back to More"
                  )}
                  ariaLabel={t(
                    "i18n-cont-panels-12.left.backToMore",
                    "Back to More"
                  )}
                  onClick={handleBackToMore}
                  size="small"
                />
              }
              title={t("i18n-cont-panels-12.left.skills")}
              description={headlineDescription}
              onClose={closePanel}
            />
          )}
          <SkillListPanel />
        </FlexColumn>
      )}
    </>
  );
});

// ---------------------------------------------------------------------------
// Mobile variant — Unified Browse sheet
// ---------------------------------------------------------------------------

// Clears the mobile tab bar (48px) plus an 8px gap.
const MOBILE_LAUNCHER_TOP = 56;
const MOBILE_LAUNCHER_TOP_STANDALONE = 8;

const mobileLauncherBarStyles = (theme: Theme, hasHeader: boolean) =>
  css({
    position: "fixed",
    top: `${hasHeader ? MOBILE_LAUNCHER_TOP : MOBILE_LAUNCHER_TOP_STANDALONE}px`,
    left: getSpacingPx(SPACING.md),
    zIndex: theme.zIndex.appBar,
    display: "flex",
    alignItems: "center",
    gap: getSpacingPx(SPACING.xs)
  });

const mobileLauncherStyles = (theme: Theme) =>
  css({
    backgroundColor: theme.vars.palette.background.paper,
    color: theme.vars.palette.text.primary,
    border: `1px solid ${theme.vars.palette.divider}`,
    boxShadow: SHADOW(theme).sm,
    padding: getSpacingPx(SPACING.md),
    borderRadius: BORDER_RADIUS.md,
    "&:hover": {
      backgroundColor: theme.vars.palette.action.hover
    },
    "& svg": {
      fontSize: "var(--fontSizeBig)"
    },
    "&.active": {
      backgroundColor: theme.vars.palette.primary.main,
      color: theme.vars.palette.primary.contrastText,
      "&:hover": {
        backgroundColor: theme.vars.palette.primary.dark
      }
    }
  });

const MOBILE_ROW_SX = {
  minHeight: CONTROL.height.xl,
  borderRadius: BORDER_RADIUS.sm,
  gap: SPACING.md,
  px: SPACING.sm,
  py: SPACING.xs,
  color: "text.primary",
  "& .MuiListItemIcon-root": {
    minWidth: ICON_SIZE.lg,
    justifyContent: "center",
    color: "text.secondary",
    "& svg": { fontSize: ICON_SIZE.md }
  }
} as const;

const MOBILE_ROW_TEXT_SX = {
  "& .MuiListItemText-primary": {
    color: "text.primary"
  }
} as const;

const MOBILE_ACTIVE_PROJECT_TEXT_SX = {
  "& .MuiListItemText-primary": {
    color: "text.primary",
    fontWeight: FONT_WEIGHT.semibold
  }
} as const;

const MobileBrowseSheetBody = memo(function MobileBrowseSheetBody({
  projectId,
  activeTabType,
  activeTabRef,
  hiddenViews,
  onSelectSubView,
  onOpenNewProject,
  onClose
}: {
  readonly projectId: string;
  readonly activeTabType: string | null;
  readonly activeTabRef: string | null;
  readonly hiddenViews: readonly LeftPanelView[];
  readonly onSelectSubView: (view: LeftPanelView) => void;
  readonly onOpenNewProject: () => void;
  readonly onClose: () => void;
}) {
  const { t } = useTranslation();
  const { data: projects } = useProjects();
  const { projectName } = useProjectFolder(projectId);
  const openProject = useOpenProject();
  const openNewProjectTab = useOpenNewProjectTab();
  const appMenuActions = useAppMenuActions(onClose);
  const [projectsExpanded, setProjectsExpanded] = useState(false);

  // Normalize loose/unset projectId onto the Personal project so the active
  // project always renders its filled dot and Active label on initial load.
  const personalProject = projects?.find((project) => project.isPersonal);
  const effectiveProjectId = projects?.some(
    (project) => project.id === projectId
  )
    ? projectId
    : projectId === LOOSE_PROJECT_ID || !projectId
      ? (personalProject?.id ?? projectId)
      : projectId;
  const activeProject = projects?.find(
    (project) => project.id === effectiveProjectId
  );
  const resolvedProjectName = activeProject
    ? activeProject.isPersonal
      ? t("pass3_34.projects.selector.personal", "Personal")
      : activeProject.name
    : projectName;

  const handleSelectProject = useCallback(
    (project: { id: string; name: string }) => {
      setProjectsExpanded(false);
      onClose();
      void openProject(project);
    },
    [onClose, openProject]
  );

  const handleOpenHome = useCallback(() => {
    openNewProjectTab();
    onClose();
  }, [onClose, openNewProjectTab]);

  const handleOpenTab = useCallback(
    (key: "documents" | "entities") => {
      openPageTab(key);
      onClose();
    },
    [onClose]
  );

  // Keep global Examples under More (matching desktop's More -> Application),
  // omitting only Assets which is already surfaced as Library above.
  const mobileMoreActions = useMemo(
    () => appMenuActions.filter((action) => action.key !== "assets"),
    [appMenuActions]
  );

  const isHomeActive = !activeTabType || activeTabType === "project-new";
  const isDocumentsActive =
    activeTabType === "page" && activeTabRef === "documents";
  const isReferencesActive =
    activeTabType === "page" && activeTabRef === "entities";

  const documentsCategory = getTopLevelCategory("documents");
  const entitiesCategory = getTopLevelCategory("entities");
  const chatsCategory = getTopLevelCategory("chats");
  const libraryCategory = getTopLevelCategory("library");
  const filesCategory = getTopLevelCategory("files");
  const skillsCategory = getTopLevelCategory("skills");
  const nodesCategory = getTopLevelCategory("nodes");
  const showNodes = !hiddenViews.includes("nodes");
  const showFiles = !hiddenViews.includes("files");
  const showSkills = !hiddenViews.includes("skills");

  return (
    <ScrollArea fullHeight thin sx={{ flex: 1, minHeight: 0 }}>
      <FlexColumn gap={SPACING.md} sx={{ px: SPACING.xl, py: SPACING.md }}>
        <FlexColumn>
          <SectionHeader
            title={t("i18n-cont-panels-12.left.mobile.projectSection", "Project")}
            size="small"
          />
          <ListGroup compact flush>
            <ListItemRow
              icon={<StatusDot tone="primary" size="medium" />}
              primary={
                resolvedProjectName ??
                t("pass3_34.projects.selector.personal", "Personal")
              }
              selected={projectsExpanded}
              buttonSx={MOBILE_ROW_SX}
              textSx={MOBILE_ACTIVE_PROJECT_TEXT_SX}
              aria-expanded={projectsExpanded}
              onClick={() => setProjectsExpanded((open) => !open)}
            >
              <Caption color="secondary" sx={{ ml: "auto" }}>
                {t("i18n-cont-panels-12.left.mobile.switchProject", "Switch")}
              </Caption>
              <ExpandMoreOutlinedIcon
                sx={{
                  fontSize: ICON_SIZE.md,
                  color: "text.secondary",
                  transform: projectsExpanded ? "rotate(180deg)" : "none",
                  transition: MOTION.transform,
                  ...reducedMotion({ transition: MOTION.none })
                }}
                aria-hidden
              />
            </ListItemRow>
            {projectsExpanded && (
              <>
                {(projects ?? []).map((project) => {
                  const isActive = project.id === effectiveProjectId;
                  const label = project.isPersonal
                    ? t("pass3_34.projects.selector.personal", "Personal")
                    : project.name;
                  return (
                    <ListItemRow
                      key={project.id}
                      icon={
                        <StatusDot
                          tone={isActive ? "primary" : "neutral"}
                          size="medium"
                        />
                      }
                      primary={label}
                      selected={isActive}
                      buttonSx={{ ...MOBILE_ROW_SX, pl: SPACING.xl }}
                      textSx={
                        isActive
                          ? MOBILE_ACTIVE_PROJECT_TEXT_SX
                          : MOBILE_ROW_TEXT_SX
                      }
                      onClick={() =>
                        handleSelectProject({ id: project.id, name: label })
                      }
                    >
                      {isActive && (
                        <Caption color="primary">
                          {t(
                            "i18n-cont-panels-12.left.mobile.activeProject",
                            "Active"
                          )}
                        </Caption>
                      )}
                    </ListItemRow>
                  );
                })}
                <ListItemRow
                  icon={<AddOutlinedIcon />}
                  primary={t("pass3_32.projects.newProject.title", "New project")}
                  buttonSx={{ ...MOBILE_ROW_SX, pl: SPACING.xl }}
                  textSx={MOBILE_ROW_TEXT_SX}
                  onClick={onOpenNewProject}
                />
              </>
            )}
          </ListGroup>
        </FlexColumn>

        <Divider />

        <ListGroup compact flush>
          <ListItemRow
            icon={<HomeOutlinedIcon />}
            primary={t("i18n-cont-panels-12.left.mobile.home", "Home")}
            selected={isHomeActive}
            buttonSx={MOBILE_ROW_SX}
            textSx={
              isHomeActive ? MOBILE_ACTIVE_PROJECT_TEXT_SX : MOBILE_ROW_TEXT_SX
            }
            onClick={handleOpenHome}
          />
          <ListItemRow
            icon={documentsCategory.icon}
            primary={categoryLabel("documents", documentsCategory.label, t)}
            selected={isDocumentsActive}
            buttonSx={MOBILE_ROW_SX}
            textSx={
              isDocumentsActive
                ? MOBILE_ACTIVE_PROJECT_TEXT_SX
                : MOBILE_ROW_TEXT_SX
            }
            onClick={() => handleOpenTab("documents")}
          />
          <ListItemRow
            icon={entitiesCategory.icon}
            primary={categoryLabel("entities", entitiesCategory.label, t)}
            selected={isReferencesActive}
            buttonSx={MOBILE_ROW_SX}
            textSx={
              isReferencesActive
                ? MOBILE_ACTIVE_PROJECT_TEXT_SX
                : MOBILE_ROW_TEXT_SX
            }
            onClick={() => handleOpenTab("entities")}
          />
          <ListItemRow
            icon={chatsCategory.icon}
            primary={categoryLabel("chats", chatsCategory.label, t)}
            buttonSx={MOBILE_ROW_SX}
            textSx={MOBILE_ROW_TEXT_SX}
            onClick={() => onSelectSubView("chats")}
          >
            <ChevronRightOutlinedIcon
              sx={{ ml: "auto", fontSize: ICON_SIZE.sm, color: "text.secondary" }}
              aria-hidden
            />
          </ListItemRow>
          <ListItemRow
            icon={libraryCategory.icon}
            primary={categoryLabel("library", libraryCategory.label, t)}
            buttonSx={MOBILE_ROW_SX}
            textSx={MOBILE_ROW_TEXT_SX}
            onClick={() => onSelectSubView("library")}
          >
            <ChevronRightOutlinedIcon
              sx={{ ml: "auto", fontSize: ICON_SIZE.sm, color: "text.secondary" }}
              aria-hidden
            />
          </ListItemRow>
          {showNodes && (
            <ListItemRow
              icon={nodesCategory.icon}
              primary={categoryLabel("nodes", nodesCategory.label, t)}
              buttonSx={MOBILE_ROW_SX}
              textSx={MOBILE_ROW_TEXT_SX}
              onClick={() => onSelectSubView("nodes")}
            >
              <ChevronRightOutlinedIcon
                sx={{ ml: "auto", fontSize: ICON_SIZE.sm, color: "text.secondary" }}
                aria-hidden
              />
            </ListItemRow>
          )}
        </ListGroup>

        <FlexColumn>
          <SectionHeader
            title={t("i18n-next31.more.title", "More")}
            size="small"
          />
          <ListGroup compact flush>
            {showFiles && (
              <ListItemRow
                icon={filesCategory.icon}
                primary={categoryLabel("files", filesCategory.label, t)}
                buttonSx={MOBILE_ROW_SX}
                textSx={MOBILE_ROW_TEXT_SX}
                onClick={() => onSelectSubView("files")}
              >
                <ChevronRightOutlinedIcon
                  sx={{ ml: "auto", fontSize: ICON_SIZE.sm, color: "text.secondary" }}
                  aria-hidden
                />
              </ListItemRow>
            )}
            {showSkills && (
              <ListItemRow
                icon={skillsCategory.icon}
                primary={categoryLabel("skills", skillsCategory.label, t)}
                buttonSx={MOBILE_ROW_SX}
                textSx={MOBILE_ROW_TEXT_SX}
                onClick={() => onSelectSubView("skills")}
              >
                <ChevronRightOutlinedIcon
                  sx={{ ml: "auto", fontSize: ICON_SIZE.sm, color: "text.secondary" }}
                  aria-hidden
                />
              </ListItemRow>
            )}
            {mobileMoreActions.map((action) => {
              const isActionActive =
                activeTabType === "page" && activeTabRef === action.key;
              return (
                <ListItemRow
                  key={action.key}
                  icon={action.icon}
                  primary={action.label}
                  selected={isActionActive}
                  buttonSx={MOBILE_ROW_SX}
                  textSx={
                    isActionActive
                      ? MOBILE_ACTIVE_PROJECT_TEXT_SX
                      : MOBILE_ROW_TEXT_SX
                  }
                  onClick={action.onClick}
                >
                  {action.secondary && (
                    <Caption color="secondary">{action.secondary}</Caption>
                  )}
                </ListItemRow>
              );
            })}
          </ListGroup>
        </FlexColumn>
      </FlexColumn>
    </ScrollArea>
  );
});

const MobilePanelLeft: React.FC<{
  readonly activeNodeCategory: NodeCategoryId;
  readonly setActiveNodeCategory: (id: NodeCategoryId) => void;
  readonly isVisible: boolean;
  readonly hasHeader: boolean;
  readonly onOpen: () => void;
  readonly onClose: () => void;
  readonly onViewChange: (view: LeftPanelView) => void;
  readonly handlePanelToggle: (view: LeftPanelView) => void;
  readonly projectId: string;
  readonly activeTabType: string | null;
  readonly activeTabRef: string | null;
  readonly hiddenViews: readonly LeftPanelView[];
  /**
   * In the workspace shell the top row carries the Browse button
   * (MobileRailLauncher), so this variant renders only the sheet.
   */
  readonly hideLauncher?: boolean;
}> = ({
  activeNodeCategory,
  setActiveNodeCategory,
  isVisible,
  hasHeader,
  onOpen,
  onClose,
  onViewChange,
  handlePanelToggle,
  projectId,
  activeTabType,
  activeTabRef,
  hiddenViews,
  hideLauncher = false
}) => {
  const { t } = useTranslation();
  const theme = useTheme();
  const setActiveView = usePanelStore((state) => state.setActiveView);
  const [subView, setSubView] = useState<LeftPanelView | null>(null);
  const [newProjectOpen, setNewProjectOpen] = useState(false);

  // Return to the unified Browse root whenever the sheet closes or the
  // active sub-view becomes hidden (e.g. Workbench layout turned off).
  useEffect(() => {
    if (!isVisible || (subView && hiddenViews.includes(subView))) {
      setSubView(null);
    }
  }, [hiddenViews, isVisible, subView]);

  const handleSelectSubView = useCallback(
    (view: LeftPanelView) => {
      setActiveView(view);
      setSubView(view);
    },
    [setActiveView]
  );

  const handleOpenNewProject = useCallback(() => {
    onClose();
    setNewProjectOpen(true);
  }, [onClose]);

  const sheetTitle = subView ? (
    <FlexRow component="span" align="center" gap={SPACING.xs}>
      <ToolbarIconButton
        icon={<ArrowBackOutlinedIcon />}
        ariaLabel={t(
          "i18n-cont-panels-12.left.backToBrowse",
          "Back to Browse"
        )}
        onClick={() => setSubView(null)}
        size="small"
      />
      <span>
        {categoryLabel(subView, getTopLevelCategory(subView).label, t)}
      </span>
    </FlexRow>
  ) : (
    t("i18n-next58.panels.browse", "Browse")
  );

  return (
    <>
      {!hideLauncher && (
        <div css={mobileLauncherBarStyles(theme, hasHeader)}>
          <ToolbarIconButton
            className={`panel-left-mobile-launcher ${isVisible ? "active" : ""}`}
            css={mobileLauncherStyles(theme)}
            onClick={isVisible ? onClose : onOpen}
            ariaLabel={
              isVisible
                ? t("i18n-cont-panels-12.left.closePanel")
                : t("i18n-cont-panels-12.left.openLeftPanel")
            }
            aria-expanded={isVisible}
            icon={<MenuOutlinedIcon />}
          />
        </div>
      )}

      <MobileBottomSheet
        open={isVisible}
        onClose={onClose}
        title={sheetTitle}
        ariaLabel={t("i18n-cont-panels-12.left.projectNavigationPanel")}
      >
        <FlexColumn
          sx={{
            height: "70vh",
            minHeight: 0,
            flexShrink: 1,
            overflow: "hidden"
          }}
        >
          {subView ? (
            <ContextMenuProvider>
              <ContextMenus />
              <FieldDensityContext.Provider value="compact">
                <FlexColumn
                  fullWidth
                  fullHeight
                  sx={{ minHeight: 0, overflow: "hidden", px: SPACING.md }}
                >
                  <PanelViewContent
                    activeView={subView}
                    activeNodeCategory={activeNodeCategory}
                    setActiveNodeCategory={setActiveNodeCategory}
                    handlePanelToggle={handlePanelToggle}
                    onViewChange={onViewChange}
                    projectId={projectId}
                    hiddenViews={hiddenViews}
                    isMobile
                  />
                </FlexColumn>
              </FieldDensityContext.Provider>
            </ContextMenuProvider>
          ) : (
            <MobileBrowseSheetBody
              projectId={projectId}
              activeTabType={activeTabType}
              activeTabRef={activeTabRef}
              hiddenViews={hiddenViews}
              onSelectSubView={handleSelectSubView}
              onOpenNewProject={handleOpenNewProject}
              onClose={onClose}
            />
          )}
        </FlexColumn>
      </MobileBottomSheet>

      <NewProjectDialog
        open={newProjectOpen}
        onClose={() => setNewProjectOpen(false)}
      />
    </>
  );
};

MobilePanelLeft.displayName = "MobilePanelLeft";

const PanelLeft: React.FC = () => {
  const { t } = useTranslation();
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down("sm"));
  const location = useLocation();
  const {
    activeTabType,
    activeTabRef,
    activeTabMode,
    projectId,
    personalProjectId,
    resolvePersonalProject
  } = useWorkspaceTabsStore(
    useShallow((state) => {
      const tab = state.tabs.find((t) => t.id === state.activeTabId);
      return {
        activeTabType: tab?.type ?? null,
        activeTabRef: tab?.ref ?? null,
        activeTabMode: tab?.mode ?? null,
        projectId:
          state.activeProjectId ?? state.personalProjectId ?? LOOSE_PROJECT_ID,
        personalProjectId: state.personalProjectId,
        resolvePersonalProject: state.resolvePersonalProject
      };
    })
  );
  const { data: projects } = useProjects();
  const authUserId = useAuth((state) => state.user?.id ?? null);
  const personalProject = projects?.find((project) => project.isPersonal);
  const resolvedPersonalId =
    personalProject?.id ??
    personalProjectId ??
    (authUserId ? `personal:${authUserId}` : null);
  // Desktop resolves the Personal project inside ProjectSelector, which is not
  // mounted on mobile; resolve it here on mobile so References/Documents load
  // against the real Personal project id rather than "default".
  useEffect(() => {
    if (isMobile && resolvedPersonalId) {
      resolvePersonalProject?.(resolvedPersonalId);
    }
  }, [isMobile, resolvePersonalProject, resolvedPersonalId]);

  const isStandaloneMode = location.pathname.startsWith("/standalone-chat");
  // The rail owns the app shortcuts only in the unified workspace shell;
  // legacy routes still carry them in their own header.
  const isWorkspace = location.pathname.startsWith("/workspace");
  const isNodesEditorActive =
    location.pathname.startsWith("/editor/") ||
    (location.pathname.startsWith("/workspace") &&
      (activeTabType === "workflow" || activeTabType === "game") &&
      activeTabMode === "edit");

  const activeRailTab: LeftPanelView | "" =
    activeTabType === "page" &&
    (activeTabRef === "documents" || activeTabRef === "entities")
      ? activeTabRef
      : "";

  const {
    ref: panelRef,
    size: panelSize,
    isVisible,
    isDragging,
    handleResizeStart,
    handleResize,
    handleResizeEnd,
    handlePanelToggle
  } = useResizePanel();

  const hasHeader = !isStandaloneMode;
  const panelLeftStyles = useMemo(
    () => styles(theme, hasHeader, false, isVisible, isDragging),
    [theme, hasHeader, isVisible, isDragging]
  );

  const {
    activeView: rawActiveView,
    activeNodeCategory,
    setActiveNodeCategory,
    setVisibility,
    setActiveView
  } = usePanelStore(
    useShallow((state) => ({
      activeView: state.panel.activeView,
      activeNodeCategory: state.panel.activeNodeCategory,
      setActiveNodeCategory: state.setActiveNodeCategory,
      setVisibility: state.setVisibility,
      setActiveView: state.setActiveView
    }))
  );
  const workbenchLayout = useSettingsStore(
    (state) => state.settings.workbenchLayout
  );
  const fallbackDrawerView: LeftPanelView = workbenchLayout ? "files" : "more";
  const activeView = rawActiveView || fallbackDrawerView;

  const displayActiveView: LeftPanelView =
    activeView === "assets"
      ? "library"
      : TAB_ONLY_OR_LEGACY_VIEWS.has(activeView)
        ? fallbackDrawerView
        : isWorkflowEditOnlyView(activeView) && !isNodesEditorActive
          ? fallbackDrawerView
          : !workbenchLayout && isWorkbenchOnlyLeftPanelView(activeView)
            ? "more"
            : activeView;

  const hiddenViews = useMemo<readonly LeftPanelView[]>(() => {
    const hidden: LeftPanelView[] = [];
    if (!isNodesEditorActive) {
      hidden.push(...WORKFLOW_EDIT_ONLY_VIEWS);
    }
    if (!workbenchLayout) {
      hidden.push(...WORKBENCH_ONLY_LEFT_PANEL_VIEWS);
    }
    return hidden.length > 0 ? hidden : EMPTY_LEFT_PANEL_VIEWS;
  }, [isNodesEditorActive, workbenchLayout]);

  const onViewChange = useCallback(
    (view: LeftPanelView) => {
      if (isWorkflowEditOnlyView(view) && !isNodesEditorActive) {
        return;
      }
      if (!workbenchLayout && isWorkbenchOnlyLeftPanelView(view)) {
        return;
      }
      // Documents and References open workspace tabs and always close any open
      // left drawer (on both desktop and mobile).
      if (view === "documents" || view === "entities") {
        openPageTab(view);
        setVisibility(false);
        return;
      }
      if (view === "storyboards" || view === "apps" || view === "workflows") {
        openPageTab(view === "storyboards" ? "scenes" : view);
        setVisibility(false);
        return;
      }
      if (view === "examples") {
        openPageTab("examples");
        setVisibility(false);
        return;
      }
      handlePanelToggle(view);
    },
    [handlePanelToggle, isNodesEditorActive, setVisibility, workbenchLayout]
  );

  const handleMobileOpen = useCallback(() => {
    setVisibility(true);
  }, [setVisibility]);

  const handleMobileClose = useCallback(() => {
    setVisibility(false);
  }, [setVisibility]);

  useEffect(() => {
    if (activeView === "assets") {
      setActiveView("library");
    } else if (TAB_ONLY_OR_LEGACY_VIEWS.has(activeView)) {
      setActiveView(fallbackDrawerView);
    } else if (!isNodesEditorActive && isWorkflowEditOnlyView(activeView)) {
      setActiveView(fallbackDrawerView);
      if (activeView === "nodes") {
        setVisibility(false);
      }
    } else if (!workbenchLayout && isWorkbenchOnlyLeftPanelView(activeView)) {
      setActiveView("more");
    }
  }, [
    activeView,
    fallbackDrawerView,
    isNodesEditorActive,
    setActiveView,
    setVisibility,
    workbenchLayout
  ]);

  if (isMobile) {
    return (
      <MobilePanelLeft
        activeNodeCategory={activeNodeCategory}
        setActiveNodeCategory={setActiveNodeCategory}
        isVisible={isVisible}
        hasHeader={hasHeader}
        onOpen={handleMobileOpen}
        onClose={handleMobileClose}
        onViewChange={onViewChange}
        handlePanelToggle={handlePanelToggle}
        projectId={projectId}
        activeTabType={activeTabType}
        activeTabRef={activeTabRef}
        hiddenViews={hiddenViews}
        hideLauncher={isWorkspace}
      />
    );
  }

  return (
    <div
      css={panelLeftStyles}
      className={`panel-left-container ${
        displayActiveView === "nodes" ? "is-nodes" : ""
      }`}
    >
      <ContextMenuProvider>
        <ContextMenus />
        <VerticalToolbar
          activeView={displayActiveView}
          activeRailTab={activeRailTab}
          onViewChange={onViewChange}
          hiddenViews={hiddenViews}
          showAppShortcuts={isWorkspace}
        />

        <div
          ref={panelRef}
          className={`drawer-content ${isDragging ? "dragging" : ""}`}
          role="region"
          aria-label={t("i18n-cont-panels-12.left.leftPanel")}
          aria-hidden={!isVisible}
          style={{
            width: `${effectiveLeftDrawerWidth(panelSize, displayActiveView)}px`,
            minWidth: `${
              displayActiveView === "nodes"
                ? NODES_MIN_DRAWER_WIDTH
                : LEFT_PANEL_MIN_DRAWER_WIDTH
            }px`
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.stopPropagation();
              setVisibility(false);
            }
          }}
        >
          <ResizeHandle
            orientation="vertical"
            edge="end"
            value={panelSize}
            min={PANEL_MIN_SIZE}
            max={PANEL_MAX_SIZE}
            ariaLabel={t("i18n-cont-panels-12.left.resizePanel")}
            onResize={handleResize}
            onResizeStart={handleResizeStart}
            onResizeEnd={handleResizeEnd}
          />
          <div className="panel-inner-content">
            <FieldDensityContext.Provider value="compact">
              <PanelViewContent
                activeView={displayActiveView}
                activeNodeCategory={activeNodeCategory}
                setActiveNodeCategory={setActiveNodeCategory}
                handlePanelToggle={handlePanelToggle}
                onViewChange={onViewChange}
                projectId={projectId}
                hiddenViews={hiddenViews}
              />
            </FieldDensityContext.Provider>
          </div>
        </div>
      </ContextMenuProvider>
    </div>
  );
};

PanelLeft.displayName = "PanelLeft";

export default memo(PanelLeft, isEqual);
