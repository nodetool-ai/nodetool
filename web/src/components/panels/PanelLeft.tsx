/** @jsxImportSource @emotion/react */
import { css } from "@emotion/react";
import { useTheme } from "@mui/material/styles";
import type { Theme } from "@mui/material/styles";
import { useMediaQuery } from "@mui/material";
import {
  BORDER_RADIUS,
  Divider,
  FlexColumn,
  FlexRow,
  MOTION,
  MobileBottomSheet,
  SHADOW,
  SPACING,
  ScrollArea,
  ToolbarIconButton,
  Tooltip,
  Z_INDEX,
  getSpacingPx,
  reducedMotion,
  thinScrollbarStyles,
  PanelHeader,
  ResizeHandle
} from "../ui_primitives";
import {
  useResizePanel,
  PANEL_MIN_SIZE,
  PANEL_MAX_SIZE
} from "../../hooks/handlers/useResizePanel";
import isEqual from "../../utils/isEqual";
import { memo, useCallback, useEffect, useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import AssetGrid from "../assets/AssetGrid";
import {
  AssetGridStoreProvider,
  LIBRARY_ASSET_GRID_STORE_KEY
} from "../../stores/AssetGridStore";
import HidePanelOnAssetOpen from "./HidePanelOnAssetOpen";
import WorkflowList from "../workflows/WorkflowList";
import WorkflowForm from "../workflows/WorkflowForm";
import CreateWorkflowButton from "../workflows/CreateWorkflowButton";
import TimelineListPanel, {
  CreateTimelineButton
} from "../timeline/TimelineListPanel";
import SketchListPanel, { CreateSketchButton } from "../sketch/SketchListPanel";
import StoryboardListPanel, {
  CreateStoryboardButton
} from "../storyboard/StoryboardListPanel";
import EntityListPanel, {
  CreateEntityButton
} from "../entities/EntityListPanel";
import ScriptListPanel, { CreateScriptButton } from "../script/ScriptListPanel";
import JsScriptListPanel, {
  CreateJsScriptButton
} from "../jsScript/JsScriptListPanel";
import SkillListPanel from "../skills/SkillListPanel";
import ChatListPanel from "../chat/ChatListPanel";
import ApplicationListPanel, {
  CreateApplicationButton,
  CreateApplicationFromWorkflowButton
} from "../applications/ApplicationListPanel";
import HistoryTilesPanel from "../node_menu/HistoryTilesPanel";
import FavoritesTiles from "../node_menu/FavoritesTiles";
import QuickAccessSidebar from "../node_menu/QuickAccessSidebar";
import NodeLibrary from "../node_menu/NodeLibrary";
import AppShortcuts from "./AppShortcuts";
import ProjectsRailButton from "../projects/ProjectsRailButton";
import MorePanel from "./MorePanel";
import DocumentsTree from "./DocumentsTree";
import WorkspaceTree from "../workspaces/WorkspaceTree";
import ProjectPanelHeader from "./ProjectPanelHeader";
import { ProjectFolderNoticeById } from "../projects/ProjectFolderNotice";

import {
  LeftPanelView,
  NodeCategoryId,
  usePanelStore
} from "../../stores/PanelStore";
import { useWorkflowManager } from "../../contexts/WorkflowManagerContext";
import {
  LOOSE_PROJECT_ID,
  useWorkspaceTabsStore
} from "../../stores/WorkspaceTabsStore";
import { PAGE_TAB_TITLES } from "../workspace/pageTabs";
import { openPageTab } from "../workspace/openPageTab";
import {
  LEFT_PANEL_TOP_LEVEL,
  getTopLevelCategory,
  isDocumentPanelView,
  isMorePanelView
} from "../../config/quickAccessCategories";
import type { LeftPanelTopLevelCategory } from "../../config/quickAccessCategories";
import { ContextMenuProvider } from "../../providers/ContextMenuProvider";
import ContextMenus from "../context_menus/ContextMenus";
import { useLocation, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  TOOLBAR_WIDTH,
  LEFT_PANEL_MIN_DRAWER_WIDTH
} from "../../config/constants";
import ThemeToggle from "../ui/ThemeToggle";
import MenuIcon from "@mui/icons-material/Menu";
import CodeIcon from "@mui/icons-material/Code";

import Fullscreen from "@mui/icons-material/Fullscreen";

const HEADER_HEIGHT = 77;
const HEADER_HEIGHT_MOBILE = 40;

const WORKFLOW_EDIT_ONLY_VIEWS: readonly LeftPanelView[] = [
  "nodes",
  "settings",
  "history",
  "favorites"
];
const EMPTY_LEFT_PANEL_VIEWS: readonly LeftPanelView[] = [];

const isWorkflowEditOnlyView = (view: string): view is LeftPanelView =>
  (WORKFLOW_EDIT_ONLY_VIEWS as readonly string[]).includes(view);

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
      backgroundColor: theme.vars.palette.background.default,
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
      backgroundColor: theme.vars.palette.background.default,
      borderRight: `1px solid ${theme.vars.palette.divider}`,
      paddingTop: getSpacingPx(SPACING.xs),
      paddingBottom: getSpacingPx(SPACING.md),

      "& .toolbar-divider": {
        flexShrink: 0
      },

      "& .quick-access-top": {
        flex: 1,
        minHeight: 0,
        paddingInline: getSpacingPx(SPACING.xs),
        overflowX: "hidden",
        overflowY: "auto",
        ...thinScrollbarStyles(theme)
      },

      "& .quick-access-bottom, & .quick-access-group": {
        flexShrink: 0
      },

      // A labelled destination outside the quick-access list (Projects).
      "& > .rail-button": {
        width: "auto",
        marginInline: getSpacingPx(SPACING.xs)
      },

      "& .MuiIconButton-root, .MuiButton-root": {
        padding: `${theme.spacing(1)}`,
        margin: `0 ${theme.spacing(SPACING.xs)}`,
        borderRadius: BORDER_RADIUS.lg,
        backgroundColor: "transparent",
        transition: `${MOTION.background}, color ${MOTION.fast}`,

        "& svg": {
          fontSize: "var(--fontSizeBig)",
          color: theme.vars.palette.text.secondary,
          transition: `color ${MOTION.fast}`
        },

        "&:hover": {
          backgroundColor: theme.vars.palette.action.hover,
          "& svg": {
            color: theme.vars.palette.text.primary
          }
        },

        "&.active": {
          backgroundColor: theme.vars.palette.action.selected,
          "& svg": {
            color: theme.vars.palette.text.primary
          }
        },

        "&:focus-visible": {
          outline: `2px solid ${theme.vars.palette.primary.main}`,
          outlineOffset: "-2px"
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
  onViewChange,
  handlePanelToggle,
  hiddenViews,
  showAppShortcuts = false,
  showProjects = false
}: {
  activeView: LeftPanelView;
  onViewChange: (view: LeftPanelView) => void;
  handlePanelToggle: () => void;
  hiddenViews: readonly LeftPanelView[];
  /** App-wide shortcuts and menu events, owned by the workspace shell. */
  showAppShortcuts?: boolean;
  /** Projects open as tabs, so the entry only exists in the workspace shell. */
  showProjects?: boolean;
}) {
  const { t } = useTranslation();
  const panelVisible = usePanelStore((state) => state.panel.isVisible);

  // Sidebar shows the view as "active" only when the panel is open and
  // that view is selected.
  const renderedActive: LeftPanelView | "" = panelVisible ? activeView : "";

  return (
    <div className="vertical-toolbar">
      {showAppShortcuts && <AppShortcuts />}
      {showProjects && (
        <>
          <ProjectsRailButton labelled />
          <Divider className="toolbar-divider" sx={{ mx: SPACING.lg }} />
        </>
      )}
      <QuickAccessSidebar
        activeCategory={renderedActive}
        onCategoryClick={onViewChange}
        hiddenViews={hiddenViews}
      />
      <Divider className="toolbar-divider" sx={{ mx: SPACING.lg }} />
      <ThemeToggle />
      <Tooltip title={t("i18n-cont-panels-12.left.togglePanel")} placement="right-start">
        <ToolbarIconButton
          tabIndex={-1}
          ariaLabel={t("i18n-cont-panels-12.left.togglePanel")}
          onClick={handlePanelToggle}
          icon={<CodeIcon />}
        />
      </Tooltip>
    </div>
  );
});

const PanelViewContent = memo(function PanelViewContent({
  activeView,
  activeNodeCategory,
  setActiveNodeCategory,
  handlePanelToggle,
  projectId,
  hiddenViews,
  isMobile = false
}: {
  readonly activeView: LeftPanelView;
  readonly activeNodeCategory: NodeCategoryId;
  readonly setActiveNodeCategory: (id: NodeCategoryId) => void;
  readonly handlePanelToggle: (view: LeftPanelView) => void;
  readonly projectId: string;
  readonly hiddenViews: readonly LeftPanelView[];
  readonly isMobile?: boolean;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const path = useLocation().pathname;
  const currentWorkflow = useWorkflowManager((state) =>
    state.currentWorkflowId
      ? (state.nodeStores[state.currentWorkflowId]?.getState().getWorkflow() ??
        null)
      : null
  );
  const setVisibility = usePanelStore((state) => state.setVisibility);
  const closePanel = useCallback(() => setVisibility(false), [setVisibility]);
  const activeCategory = getTopLevelCategory(activeView);
  const headlineDescription = categoryDescription(activeView, activeCategory.description, t);

  const openTab = useWorkspaceTabsStore((state) => state.openTab);
  // The asset library is a workspace tab like the other manager pages, not a
  // route of its own.
  const handleFullscreenClick = useCallback(() => {
    openTab({
      type: "page",
      ref: "assets",
      mode: "view",
      title: PAGE_TAB_TITLES.assets
    });
    navigate("/workspace");
    handlePanelToggle("library");
  }, [openTab, navigate, handlePanelToggle]);

  const handleEntitiesFullscreenClick = useCallback(() => {
    openTab({
      type: "page",
      ref: "entities",
      mode: "view",
      title: PAGE_TAB_TITLES.entities
    });
    navigate("/workspace");
    handlePanelToggle("entities");
  }, [openTab, navigate, handlePanelToggle]);

  if (activeView === "nodes") {
    return (
      <NodeLibrary
        activeSubcategory={activeNodeCategory}
        onSubcategoryChange={setActiveNodeCategory}
        isMobile={isMobile}
      />
    );
  }

  if (activeView === "more") {
    return (
      <MorePanel
        onSelectView={handlePanelToggle}
        hiddenViews={hiddenViews}
        onAppPageAction={closePanel}
        isMobile={isMobile}
      />
    );
  }

  if (activeView === "documents") {
    return <DocumentsTree projectId={projectId} isMobile={isMobile} />;
  }

  return (
    <>
      {activeView === "history" && (
        <FlexColumn
          className="history-panel-container"
          fullWidth
          fullHeight
          sx={{
            overflow: "hidden"
          }}
        >
          {!isMobile && (
            <PanelHeader
              title={t("i18n-cont-panels-12.left.recentNodes")}
              docsTopic={activeCategory.docsTopic}
              description={headlineDescription}
            />
          )}
          <HistoryTilesPanel />
        </FlexColumn>
      )}
      {activeView === "favorites" && (
        <FlexColumn
          className="favorites-panel-container"
          fullWidth
          fullHeight
          sx={{
            overflow: "hidden"
          }}
        >
          {!isMobile && (
            <PanelHeader
              title={t("i18n-cont-panels-12.left.favoriteNodes")}
              docsTopic={activeCategory.docsTopic}
              description={headlineDescription}
            />
          )}
          <ScrollArea fullHeight>
            <FavoritesTiles showEmpty hideHeader />
          </ScrollArea>
        </FlexColumn>
      )}
      {activeView === "library" && (
        <FlexColumn
          className="library-container"
          fullWidth
          fullHeight
          sx={{
            overflow: "hidden"
          }}
        >
          {!isMobile && (
            <PanelHeader
              title={t("i18n-cont-panels-12.left.library")}
              docsTopic={activeCategory.docsTopic}
              description={headlineDescription}
              actions={
                <Tooltip title={t("i18n-cont-panels-12.left.openFullPage")} placement="right-start">
                  <ToolbarIconButton
                    className={`${path === "/assets" ? "active" : ""}`}
                    onClick={handleFullscreenClick}
                    tabIndex={-1}
                    icon={<Fullscreen />}
                    ariaLabel={t("i18n-cont-panels-12.left.openLibraryFullPage")}
                  />
                </Tooltip>
              }
            />
          )}
          <AssetGridStoreProvider persistKey={LIBRARY_ASSET_GRID_STORE_KEY}>
            {/* The phone sheet unmounts its content when it closes, which
                would take the viewer with it. */}
            {!isMobile && <HidePanelOnAssetOpen />}
            <AssetGrid maxItemSize={5} isMobile={isMobile} forceGlobalAssets />
          </AssetGridStoreProvider>
        </FlexColumn>
      )}
      {activeView === "files" && (
        <FlexColumn
          className="project-files-container"
          fullWidth
          fullHeight
          sx={{
            overflow: "hidden"
          }}
        >
          <ProjectFolderNoticeById projectId={projectId} />
          <WorkspaceTree projectId={projectId} />
        </FlexColumn>
      )}
      {activeView === "workflows" && (
        <FlexColumn
          className="workflow-grid-container"
          fullWidth
          fullHeight
          sx={{
            overflow: "hidden"
          }}
        >
          {!isMobile && (
            <PanelHeader
              title={t("i18n-cont-panels-12.left.workflows")}
              docsTopic={activeCategory.docsTopic}
              description={headlineDescription}
              actions={<CreateWorkflowButton projectId={projectId} />}
            />
          )}
          <ScrollArea fullHeight>
            <WorkflowList projectId={projectId} />
          </ScrollArea>
        </FlexColumn>
      )}
      {activeView === "chats" && (
        <FlexColumn
          className="chat-list-container"
          fullWidth
          fullHeight
          sx={{
            overflow: "hidden"
          }}
        >
          {!isMobile && (
            <PanelHeader
              title={t("i18n-cont-panels-12.left.chats")}
              docsTopic={activeCategory.docsTopic}
              description={headlineDescription}
            />
          )}
          <ChatListPanel projectId={projectId} />
        </FlexColumn>
      )}
      {activeView === "sketches" && (
        <FlexColumn
          className="sketch-list-container"
          fullWidth
          fullHeight
          sx={{
            overflow: "hidden"
          }}
        >
          {!isMobile && (
            <PanelHeader
              title={t("i18n-cont-panels-12.left.sketches")}
              docsTopic={activeCategory.docsTopic}
              description={headlineDescription}
              actions={<CreateSketchButton />}
            />
          )}
          <SketchListPanel projectId={projectId} />
        </FlexColumn>
      )}
      {activeView === "timelines" && (
        <FlexColumn
          className="timeline-list-container"
          fullWidth
          fullHeight
          sx={{
            overflow: "hidden"
          }}
        >
          {!isMobile && (
            <PanelHeader
              title={t("i18n-cont-panels-12.left.timelines")}
              docsTopic={activeCategory.docsTopic}
              description={headlineDescription}
              actions={<CreateTimelineButton />}
            />
          )}
          <TimelineListPanel projectId={projectId} />
        </FlexColumn>
      )}
      {activeView === "storyboards" && (
        <FlexColumn
          className="storyboard-list-container"
          fullWidth
          fullHeight
          sx={{
            overflow: "hidden"
          }}
        >
          {!isMobile && (
            <PanelHeader
              title={t("i18n-cont-panels-12.left.storyboards")}
              docsTopic={activeCategory.docsTopic}
              description={headlineDescription}
              actions={<CreateStoryboardButton />}
            />
          )}
          <StoryboardListPanel projectId={projectId} />
        </FlexColumn>
      )}
      {activeView === "entities" && (
        <FlexColumn
          className="entity-list-container"
          fullWidth
          fullHeight
          sx={{
            overflow: "hidden"
          }}
        >
          {!isMobile && (
            <PanelHeader
              title={t("i18n-cont-panels-12.left.entities")}
              docsTopic={activeCategory.docsTopic}
              description={headlineDescription}
              actions={
                <>
                  <Tooltip title={t("i18n-cont-panels-12.left.openFullPage")} placement="right-start">
                    <ToolbarIconButton
                      onClick={handleEntitiesFullscreenClick}
                      tabIndex={-1}
                      icon={<Fullscreen />}
                      ariaLabel={t("i18n-cont-panels-12.left.openEntitiesFullPage")}
                    />
                  </Tooltip>
                  <CreateEntityButton projectId={projectId} />
                </>
              }
            />
          )}
          <EntityListPanel projectId={projectId} />
        </FlexColumn>
      )}
      {activeView === "scripts" && (
        <FlexColumn
          className="script-list-container"
          fullWidth
          fullHeight
          sx={{
            overflow: "hidden"
          }}
        >
          {!isMobile && (
            <PanelHeader
              title={t("i18n-cont-panels-12.left.scripts")}
              docsTopic={activeCategory.docsTopic}
              description={headlineDescription}
              actions={<CreateScriptButton />}
            />
          )}
          <ScriptListPanel projectId={projectId} />
        </FlexColumn>
      )}
      {activeView === "jsscripts" && (
        <FlexColumn
          className="jsscript-list-container"
          fullWidth
          fullHeight
          sx={{
            overflow: "hidden"
          }}
        >
          {!isMobile && (
            <PanelHeader
              title={t("i18n-cont-panels-12.left.jsScripts")}
              docsTopic={activeCategory.docsTopic}
              description={headlineDescription}
              actions={<CreateJsScriptButton />}
            />
          )}
          <JsScriptListPanel projectId={projectId} />
        </FlexColumn>
      )}
      {activeView === "skills" && (
        <FlexColumn
          className="skill-list-container"
          fullWidth
          fullHeight
          sx={{
            overflow: "hidden"
          }}
        >
          {!isMobile && (
            <PanelHeader
              title={t("i18n-cont-panels-12.left.skills")}
              docsTopic={activeCategory.docsTopic}
              description={headlineDescription}
            />
          )}
          <SkillListPanel />
        </FlexColumn>
      )}
      {activeView === "apps" && (
        <FlexColumn
          className="application-list-container"
          fullWidth
          fullHeight
          sx={{
            overflow: "hidden"
          }}
        >
          {!isMobile && (
            <PanelHeader
              title={t("i18n-cont-panels-12.left.apps")}
              docsTopic={activeCategory.docsTopic}
              description={headlineDescription}
              actions={
                <>
                  <CreateApplicationFromWorkflowButton projectId={projectId} />
                  <CreateApplicationButton />
                </>
              }
            />
          )}
          <ApplicationListPanel projectId={projectId} />
        </FlexColumn>
      )}
      {activeView === "settings" && currentWorkflow && (
        <FlexColumn
          className="workflow-settings-container"
          fullWidth
          fullHeight
          sx={{
            overflow: "hidden"
          }}
        >
          {!isMobile && (
            <PanelHeader
              title={t("i18n-cont-panels-12.left.workflowSettings")}
              docsTopic={activeCategory.docsTopic}
              description={headlineDescription}
            />
          )}
          <ScrollArea fullHeight>
            <WorkflowForm workflow={currentWorkflow} onClose={closePanel} />
          </ScrollArea>
        </FlexColumn>
      )}
    </>
  );
});

/**
 * Chats, Documents and Files are the three sections of the selected project.
 * Each one sits under the project's name, and every other view stays as it was.
 */
const isProjectSection = (view: LeftPanelView): boolean =>
  view === "chats" || view === "files" || isDocumentPanelView(view);

type PanelContentProps = React.ComponentProps<typeof PanelViewContent>;

const PanelContent = memo(function PanelContent(props: PanelContentProps) {
  if (!isProjectSection(props.activeView)) {
    return <PanelViewContent {...props} />;
  }
  return (
    <FlexColumn fullWidth fullHeight sx={{ overflow: "hidden" }}>
      <ProjectPanelHeader projectId={props.projectId} />
      <FlexColumn fullWidth sx={{ flex: 1, minHeight: 0, overflow: "hidden" }}>
        <PanelViewContent {...props} />
      </FlexColumn>
    </FlexColumn>
  );
});

// ---------------------------------------------------------------------------
// Mobile variant
// ---------------------------------------------------------------------------

// Clears the mobile tab bar (48px) plus an 8px gap.
const MOBILE_LAUNCHER_TOP = 56;
const MOBILE_LAUNCHER_TOP_STANDALONE = 8;

// Chrome shared by every button in the floating mobile launcher cluster.
const mobileLauncherChrome = (theme: Theme) => ({
  backgroundColor: theme.vars.palette.background.paper,
  color: theme.vars.palette.text.primary,
  border: `1px solid ${theme.vars.palette.divider}`,
  boxShadow: SHADOW(theme).sm,
  padding: getSpacingPx(SPACING.md),
  borderRadius: BORDER_RADIUS.lg,
  "&:hover": {
    backgroundColor: theme.vars.palette.action.hover
  },
  "& svg": {
    fontSize: "var(--fontSizeBig)"
  }
});

// The floating panel toggle in the top-left corner, used on the mobile routes
// that have no top row of their own. In the workspace shell the toggle sits in
// the tab bar instead (MobileRailLauncher).
const mobileLauncherBarStyles = (theme: Theme, hasHeader: boolean) =>
  css({
    position: "fixed",
    top: `${hasHeader ? MOBILE_LAUNCHER_TOP : MOBILE_LAUNCHER_TOP_STANDALONE}px`,
    left: 8,
    zIndex: theme.zIndex.appBar,
    display: "flex",
    alignItems: "center",
    gap: getSpacingPx(SPACING.xs)
  });

const mobileLauncherStyles = (theme: Theme) =>
  css({
    ...mobileLauncherChrome(theme),
    "&.active": {
      backgroundColor: theme.vars.palette.primary.main,
      color: theme.vars.palette.primary.contrastText,
      "&:hover": {
        backgroundColor: theme.vars.palette.primary.dark
      }
    }
  });

const mobileHeaderExtrasStyles = (theme: Theme) =>
  css({
    display: "flex",
    // Every top-level view gets a tab, so the row scrolls sideways rather than
    // wrapping into several rows of icons above the sheet content.
    flexWrap: "nowrap",
    gap: getSpacingPx(SPACING.xs),
    padding: `${getSpacingPx(SPACING.md)} ${getSpacingPx(SPACING.lg)}`,
    overflowX: "auto",
    WebkitOverflowScrolling: "touch",
    "& .mobile-tab-group": {
      flexShrink: 0
    },
    "& .mobile-tab-group + .mobile-tab-group": {
      marginLeft: getSpacingPx(SPACING.xs),
      paddingLeft: getSpacingPx(SPACING.md),
      borderLeft: `1px solid ${theme.vars.palette.divider}`
    },
    "& .tab-button": {
      flexShrink: 0,
      padding: `${getSpacingPx(SPACING.sm)} ${getSpacingPx(SPACING.lg)}`, // was 6px 10px
      borderRadius: BORDER_RADIUS.lg,
      color: theme.vars.palette.text.secondary,
      minWidth: "auto",
      "&.active": {
        backgroundColor: `${theme.vars.palette.action.selected}66`,
        color: theme.vars.palette.primary.main,
        boxShadow: `0 0 0 1px ${theme.vars.palette.primary.main}44 inset`
      },
      "& svg": {
        fontSize: "var(--fontSizeBig)"
      }
    }
  });

// The create action each list view offers, mirroring the desktop panel
// headlines (which mobile hides in favour of the sheet header).
const MOBILE_CREATE_ACTIONS: Partial<
  Record<LeftPanelView, React.ComponentType<{ readonly projectId?: string }>>
> = {
  workflows: CreateWorkflowButton,
  sketches: CreateSketchButton,
  timelines: CreateTimelineButton,
  storyboards: CreateStoryboardButton,
  entities: CreateEntityButton,
  scripts: CreateScriptButton,
  jsscripts: CreateJsScriptButton,
  apps: CreateApplicationButton
};

const CATEGORY_TRANSLATION_KEYS: Partial<Record<LeftPanelView, string>> = {
  documents: "documents", nodes: "nodes", favorites: "favoriteNodes", history: "recentNodes", settings: "workflowSettings",
  workflows: "workflows", apps: "apps", chats: "chats", sketches: "sketches", scripts: "scripts", storyboards: "storyboards",
  entities: "entities", examples: "examples", timelines: "timelines", jsscripts: "jsScripts", skills: "skills", assets: "assets",
  files: "files", library: "library", more: "more"
};

// Labels whose key differs from the description key: Files reads "Project
// files" so it is not taken for the Library (study 26, A9).
const CATEGORY_LABEL_KEYS: Partial<Record<LeftPanelView, string>> = {
  files: "projectFiles"
};

const categoryLabel = (id: LeftPanelView, fallback: string, t: ReturnType<typeof useTranslation>["t"]): string => {
  const key = CATEGORY_LABEL_KEYS[id] ?? CATEGORY_TRANSLATION_KEYS[id];
  return key ? t(`i18n-cont-panels-12.left.categories.${key}`, { defaultValue: fallback }) : fallback;
};

const categoryDescription = (id: LeftPanelView, fallback: string, t: ReturnType<typeof useTranslation>["t"]): string => {
  const key = CATEGORY_TRANSLATION_KEYS[id];
  return key ? t(`i18n-cont-panels-12.left.categoryDescriptions.${key}`) : fallback;
};

interface MobilePanelCategoryButtonProps {
  readonly category: LeftPanelTopLevelCategory;
  readonly active: boolean;
  readonly onSelect: (view: LeftPanelView) => void;
}

const MobilePanelCategoryButton = ({
  category,
  active,
  onSelect
}: MobilePanelCategoryButtonProps) => {
  const { t } = useTranslation();
  const label = categoryLabel(category.id, category.label, t);
  const handleClick = useCallback(
    () => onSelect(category.id),
    [category.id, onSelect]
  );

  return (
    <Tooltip
      title={label}
      placement="bottom"
    >
      <ToolbarIconButton
        className="tab-button"
        active={active}
        aria-pressed={active}
        onClick={handleClick}
        ariaLabel={label}
        tabIndex={-1}
        icon={category.icon}
      />
    </Tooltip>
  );
};

const MobilePanelLeft: React.FC<{
  readonly activeView: LeftPanelView;
  readonly activeNodeCategory: NodeCategoryId;
  readonly setActiveNodeCategory: (id: NodeCategoryId) => void;
  readonly isVisible: boolean;
  readonly hasHeader: boolean;
  readonly onOpen: () => void;
  readonly onClose: () => void;
  readonly onViewChange: (view: LeftPanelView) => void;
  readonly handlePanelToggle: (view: LeftPanelView) => void;
  readonly projectId: string;
  /** Views to omit from the consolidated panel. */
  readonly hiddenViews: readonly LeftPanelView[];
  /**
   * In the workspace shell the top row carries the launcher buttons
   * (MobileRailLauncher), so this variant renders only the sheet.
   */
  readonly hideLauncher?: boolean;
  /** Same condition as the desktop rail's showProjects. */
  readonly showProjects?: boolean;
}> = ({
  activeView,
  activeNodeCategory,
  setActiveNodeCategory,
  isVisible,
  hasHeader,
  onOpen,
  onClose,
  onViewChange,
  handlePanelToggle,
  projectId,
  hiddenViews,
  hideLauncher = false,
  showProjects = false
}) => {
  const { t } = useTranslation();
  const theme = useTheme();

  const handleSheetViewChange = useCallback(
    (view: LeftPanelView) => {
      onViewChange(view);
    },
    [onViewChange]
  );

  const CreateAction = MOBILE_CREATE_ACTIONS[activeView];
  const launcherTitle = categoryLabel(activeView, getTopLevelCategory(activeView).label, t);

  return (
    <>
      {!hideLauncher && (
        <div css={mobileLauncherBarStyles(theme, hasHeader)}>
          <ToolbarIconButton
            className={`panel-left-mobile-launcher ${isVisible ? "active" : ""}`}
            css={mobileLauncherStyles(theme)}
            onClick={isVisible ? onClose : onOpen}
            ariaLabel={isVisible ? t("i18n-cont-panels-12.left.closePanel") : t("i18n-cont-panels-12.left.openLeftPanel")}
            aria-expanded={isVisible}
            tabIndex={-1}
            icon={<MenuIcon />}
          />
        </div>
      )}

      <MobileBottomSheet
        open={isVisible}
        onClose={onClose}
        title={launcherTitle}
        ariaLabel={t("i18n-cont-panels-12.left.projectNavigationPanel")}
        headerExtras={
          <div css={mobileHeaderExtrasStyles(theme)}>
            <FlexRow className="mobile-tab-group" gap={SPACING.xs}>
              {showProjects && (
                <ProjectsRailButton
                  onSelect={onClose}
                  tooltipPlacement="bottom"
                />
              )}
              {LEFT_PANEL_TOP_LEVEL.filter(
                (category) => !hiddenViews.includes(category.id)
              ).map((category) => (
                <MobilePanelCategoryButton
                  key={category.id}
                  category={category}
                  active={
                    category.id === "documents"
                      ? isDocumentPanelView(activeView)
                      : category.id === "more"
                      ? isMorePanelView(activeView)
                      : activeView === category.id
                  }
                  onSelect={handleSheetViewChange}
                />
              ))}
            </FlexRow>
          </div>
        }
        // In the title row, not at the end of the tab rail, where a phone
        // scrolled it out of sight.
        headerActions={CreateAction && <CreateAction projectId={projectId} />}
      >
        <FlexColumn
          sx={{
            height: "65vh",
            overflow: "hidden",
            // The desktop panel pads its content; the sheet needs a gutter
            // too, or search fields and card grids meet the screen edge.
            px: SPACING.md
          }}
        >
          <ContextMenuProvider>
            <ContextMenus />
            <PanelContent
              activeView={activeView}
              activeNodeCategory={activeNodeCategory}
              setActiveNodeCategory={setActiveNodeCategory}
              handlePanelToggle={handlePanelToggle}
              projectId={projectId}
              hiddenViews={hiddenViews}
              isMobile
            />
          </ContextMenuProvider>
        </FlexColumn>
      </MobileBottomSheet>
    </>
  );
};

MobilePanelLeft.displayName = "MobilePanelLeft";

const PanelLeft: React.FC = () => {
  const { t } = useTranslation();
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down("sm"));
  const location = useLocation();
  const { activeTabType, activeTabMode, projectId } = useWorkspaceTabsStore(
    useShallow((state) => {
      const tab = state.tabs.find((t) => t.id === state.activeTabId);
      return {
        activeTabType: tab?.type ?? null,
        activeTabMode: tab?.mode ?? null,
        projectId:
          state.activeProjectId ?? state.personalProjectId ?? LOOSE_PROJECT_ID
      };
    })
  );

  const isStandaloneMode = location.pathname.startsWith("/standalone-chat");
  // The rail owns the app shortcuts only in the unified workspace shell;
  // legacy routes still carry them in their own header.
  const isWorkspace = location.pathname.startsWith("/workspace");
  const isWorkflowEditActive =
    location.pathname.startsWith("/editor/") ||
    (location.pathname.startsWith("/workspace") &&
      activeTabType === "workflow" &&
      activeTabMode === "edit");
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
  const activeView = rawActiveView || "workflows";

  // Examples is a workspace tab, not a panel view; a view persisted before
  // that falls back to Chats.
  const displayActiveView: LeftPanelView =
    activeView === "assets"
      ? "library"
      : activeView === "examples"
        ? "chats"
      : isDocumentPanelView(activeView)
        ? "files"
      : isWorkflowEditOnlyView(activeView) && !isWorkflowEditActive
        ? "workflows"
        : activeView;

  const hiddenViews = isWorkflowEditActive
    ? EMPTY_LEFT_PANEL_VIEWS
    : WORKFLOW_EDIT_ONLY_VIEWS;

  const onViewChange = useCallback(
    (view: LeftPanelView) => {
      if (isWorkflowEditOnlyView(view) && !isWorkflowEditActive) {
        return;
      }
      // The rail's Examples icon opens the Examples tab, the one example
      // browser. The mobile sheet closes so the tab is not hidden behind it.
      if (view === "examples") {
        openPageTab("examples");
        if (isMobile) {
          setVisibility(false);
        }
        return;
      }
      handlePanelToggle(view);
    },
    [handlePanelToggle, isWorkflowEditActive, isMobile, setVisibility]
  );

  const handlePanelToggleClick = useCallback(() => {
    handlePanelToggle(displayActiveView);
  }, [handlePanelToggle, displayActiveView]);

  const handleMobileOpen = useCallback(() => {
    handlePanelToggle(displayActiveView);
  }, [handlePanelToggle, displayActiveView]);

  const handleMobileClose = useCallback(() => {
    setVisibility(false);
  }, [setVisibility]);

  useEffect(() => {
    if (activeView === "assets") {
      setActiveView("library");
    } else if (activeView === "examples") {
      setActiveView("chats");
    } else if (isDocumentPanelView(activeView)) {
      setActiveView("files");
    } else if (!isWorkflowEditActive && isWorkflowEditOnlyView(activeView)) {
      setActiveView("workflows");
    }
  }, [activeView, isWorkflowEditActive, setActiveView]);

  if (isMobile) {
    return (
      <MobilePanelLeft
        activeView={displayActiveView}
        activeNodeCategory={activeNodeCategory}
        setActiveNodeCategory={setActiveNodeCategory}
        isVisible={isVisible}
        hasHeader={hasHeader}
        onOpen={handleMobileOpen}
        onClose={handleMobileClose}
        onViewChange={onViewChange}
        handlePanelToggle={handlePanelToggle}
        projectId={projectId}
        hiddenViews={hiddenViews}
        hideLauncher={isWorkspace}
        showProjects={isWorkspace}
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
          onViewChange={onViewChange}
          handlePanelToggle={handlePanelToggleClick}
          hiddenViews={hiddenViews}
          showAppShortcuts={isWorkspace}
          showProjects={isWorkspace}
        />

        <div
          ref={panelRef}
          className={`drawer-content ${isDragging ? "dragging" : ""}`}
          role="region"
          aria-label={t("i18n-cont-panels-12.left.leftPanel")}
          aria-hidden={!isVisible}
          style={{
            width: `${Math.max(
              panelSize - TOOLBAR_WIDTH,
              LEFT_PANEL_MIN_DRAWER_WIDTH
            )}px`,
            minWidth: `${LEFT_PANEL_MIN_DRAWER_WIDTH}px`
          }}
          onKeyDown={(e) => {
            if (
              e.key === "Escape" &&
              (displayActiveView === "nodes" ||
                displayActiveView === "documents" ||
                displayActiveView === "workflows" ||
                displayActiveView === "chats" ||
                displayActiveView === "sketches" ||
                displayActiveView === "timelines" ||
                displayActiveView === "storyboards" ||
                displayActiveView === "entities" ||
                displayActiveView === "scripts" ||
                displayActiveView === "jsscripts" ||
                displayActiveView === "skills")
            ) {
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
            <PanelContent
              activeView={displayActiveView}
              activeNodeCategory={activeNodeCategory}
              setActiveNodeCategory={setActiveNodeCategory}
              handlePanelToggle={handlePanelToggle}
              projectId={projectId}
              hiddenViews={hiddenViews}
            />
          </div>
        </div>
      </ContextMenuProvider>
    </div>
  );
};

PanelLeft.displayName = "PanelLeft";

export default memo(PanelLeft, isEqual);
