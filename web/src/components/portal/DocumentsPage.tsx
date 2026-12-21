/**
 * Unified project Documents page.
 *
 * Lists every document in the active project — storyboards, timelines,
 * workflows, apps, sketches, SVGs, text/markdown files, scripts, JS scripts,
 * 3D models, and games — with search, category filter chips with live counts,
 * and direct creation / example entry points.
 */

import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useState,
  type MouseEvent
} from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { useMediaQuery } from "@mui/material";
import { useTheme } from "@mui/material/styles";
import AccountTreeOutlinedIcon from "@mui/icons-material/AccountTreeOutlined";
import AddOutlinedIcon from "@mui/icons-material/AddOutlined";
import ArrowForwardIcon from "@mui/icons-material/ArrowForward";
import BrushOutlinedIcon from "@mui/icons-material/BrushOutlined";
import CategoryOutlinedIcon from "@mui/icons-material/CategoryOutlined";
import DashboardCustomizeOutlinedIcon from "@mui/icons-material/DashboardCustomizeOutlined";
import DashboardOutlinedIcon from "@mui/icons-material/DashboardOutlined";
import DataObjectOutlinedIcon from "@mui/icons-material/DataObjectOutlined";
import DescriptionOutlinedIcon from "@mui/icons-material/DescriptionOutlined";
import GridViewOutlinedIcon from "@mui/icons-material/GridViewOutlined";
import KeyboardArrowDownOutlinedIcon from "@mui/icons-material/KeyboardArrowDownOutlined";
import MovieOutlinedIcon from "@mui/icons-material/MovieOutlined";
import RecordVoiceOverOutlinedIcon from "@mui/icons-material/RecordVoiceOverOutlined";
import SpaceDashboardOutlinedIcon from "@mui/icons-material/SpaceDashboardOutlined";
import SportsEsportsOutlinedIcon from "@mui/icons-material/SportsEsportsOutlined";
import ViewInArOutlinedIcon from "@mui/icons-material/ViewInArOutlined";
import ViewListOutlinedIcon from "@mui/icons-material/ViewListOutlined";

import {
  LOOSE_PROJECT_ID,
  useWorkspaceTabsStore
} from "../../stores/WorkspaceTabsStore";
import { useAuth } from "../../stores/useAuth";
import { useProjects } from "../../hooks/useProjects";
import { trpc } from "../../trpc/client";
import {
  CANVAS_MIME_TYPE,
  canvasDisplayTitle
} from "../creative_canvas/canvasPersistence";
import ErrorBanner from "../support/ErrorBanner";
import OpenMenu from "../workspace/OpenMenu";
import { openPageTab } from "../workspace/openPageTab";
import {
  AutoGrid,
  BORDER_RADIUS,
  Box,
  Caption,
  Card,
  Chip,
  ContextMenu,
  CONTROL,
  EditorButton,
  EmptyState,
  FieldDensityContext,
  FlexColumn,
  FlexRow,
  ICON_SIZE,
  ListGroup,
  ListItemButton,
  LoadingSpinner,
  MenuItemPrimitive,
  SearchInput,
  SPACING,
  StatusPill,
  TextLink,
  ToggleGroup,
  ToggleOption,
  Tooltip,
  TruncatedText,
  TYPOGRAPHY
} from "../ui_primitives";
import {
  PROJECT_PAGE_CONTAINER_SX,
  ProjectPageHeader
} from "../pages/ProjectPageHeader";
import {
  documentProgress,
  formatDuration,
  type ProjectDocument
} from "../projects/projectStatus";
import { relativeTime } from "../../utils/formatDateAndTime";

/** Narrowest document card before the grid drops a column, in px. */
const CARD_MIN_WIDTH = 220;
/** Width of the search field on desktop, in px. */
const SEARCH_INPUT_WIDTH = 180;
/** Largest page supported by `projects.documentPage`. */
const DOCUMENT_PAGE_LIMIT = 50;
/** Maximum asset-backed documents (3D models, SVGs) loaded per project. */
const ASSET_DOCUMENT_LIMIT = 50;
const STALE_TIME_MS = 15_000;

/** Subtle secondary action button matching the navigation mockup. */
const SECONDARY_BUTTON_SX = {
  bgcolor: "background.paper",
  borderColor: "divider",
  color: "text.primary",
  "&:hover": {
    bgcolor: "action.hover",
    borderColor: "text.disabled"
  }
} as const;

/** Compact card layout with title, optional metrics, and timestamp directly underneath. */
const DOCUMENT_CARD_SX = {
  width: "100%",
  flex: 1,
  display: "flex",
  flexDirection: "column",
  gap: SPACING.sm,
  minWidth: 0,
  borderRadius: BORDER_RADIUS.lg,
  "&:hover": {
    borderColor: "primary.light"
  }
} as const;

/** Small muted type glyph placed directly before each document title. */
const TYPE_ICON_SX = {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  color: "text.secondary",
  flexShrink: 0,
  "& svg": {
    fontSize: ICON_SIZE.sm
  }
} as const;

/** Compact list container for projects with many documents. */
const DOCUMENT_LIST_SX = {
  width: "100%",
  border: "1px solid",
  borderColor: "divider",
  borderRadius: BORDER_RADIUS.lg,
  overflow: "hidden",
  bgcolor: "background.paper"
} as const;

/** Single compact row in list view with 44px minimum touch height. */
const DOCUMENT_LIST_ROW_SX = {
  minHeight: CONTROL.height.xl,
  px: SPACING.lg,
  py: SPACING.sm,
  gap: SPACING.md,
  alignItems: "center"
} as const;

/** Soft tinted pill with no border to reduce visual noise across card grids. */
const BORDERLESS_PILL_SX = {
  borderColor: "transparent"
} as const;

type DocumentSortKey = "updated" | "name" | "type";
type DocumentViewMode = "grid" | "list";

export type DocumentCategory =
  | "all"
  | "canvas"
  | "storyboard"
  | "timeline"
  | "workflow"
  | "app"
  | "sketch"
  | "script"
  | "text"
  | "model3d"
  | "game";

type ConcreteDocumentCategory = Exclude<DocumentCategory, "all">;

type DocumentTabType = ProjectDocument["type"] | "model3d" | "svg" | "canvas";

interface UnifiedDocumentItem {
  key: string;
  ref: string;
  tabType: DocumentTabType;
  category: ConcreteDocumentCategory;
  name: string;
  summary: string;
  updatedAt: string;
  progress: ReturnType<typeof documentProgress>;
}

const CATEGORY_ORDER: readonly DocumentCategory[] = [
  "all",
  "canvas",
  "storyboard",
  "timeline",
  "workflow",
  "app",
  "sketch",
  "script",
  "text",
  "model3d",
  "game"
];

const categoryForType = (type: DocumentTabType): ConcreteDocumentCategory => {
  switch (type) {
    case "canvas":
      return "canvas";
    case "storyboard":
      return "storyboard";
    case "timeline":
      return "timeline";
    case "workflow":
      return "workflow";
    case "application":
      return "app";
    case "sketch":
    case "svg":
      return "sketch";
    case "script":
    case "jsscript":
      return "script";
    case "text":
      return "text";
    case "model3d":
      return "model3d";
    case "game":
      return "game";
  }
};

const categoryLabel = (category: DocumentCategory, t: TFunction): string => {
  switch (category) {
    case "all":
      return t("portal.documentsPage.filters.all", "All");
    case "canvas":
      return t("portal.documentsPage.filters.canvases", "Canvases");
    case "storyboard":
      return t("portal.documentsPage.filters.storyboards", "Storyboards");
    case "timeline":
      return t("portal.documentsPage.filters.timelines", "Timelines");
    case "workflow":
      return t("portal.documentsPage.filters.workflows", "Workflows");
    case "app":
      return t("portal.documentsPage.filters.apps", "Apps");
    case "sketch":
      return t("portal.documentsPage.filters.sketches", "Sketches");
    case "script":
      return t("portal.documentsPage.filters.scripts", "Scripts");
    case "text":
      return t("portal.documentsPage.filters.text", "Text");
    case "model3d":
      return t("portal.documentsPage.filters.model3d", "3D");
    case "game":
      return t("portal.documentsPage.filters.games", "Games");
  }
};

const typeBadgeLabel = (type: DocumentTabType, t: TFunction): string => {
  switch (type) {
    case "canvas":
      return t("portal.documentsPage.types.canvas", "Canvas");
    case "storyboard":
      return t("portal.documentsPage.types.storyboard", "Storyboard");
    case "timeline":
      return t("portal.documentsPage.types.timeline", "Timeline");
    case "workflow":
      return t("portal.documentsPage.types.workflow", "Workflow");
    case "application":
      return t("portal.documentsPage.types.application", "App");
    case "sketch":
      return t("portal.documentsPage.types.sketch", "Sketch");
    case "svg":
      return t("portal.documentsPage.types.svg", "SVG");
    case "text":
      return t("portal.documentsPage.types.text", "Text");
    case "script":
      return t("portal.documentsPage.types.script", "Script");
    case "jsscript":
      return t("portal.documentsPage.types.jsscript", "JS script");
    case "model3d":
      return t("portal.documentsPage.types.model3d", "3D model");
    case "game":
      return t("portal.documentsPage.types.game", "Game");
  }
};

const documentTypeIcon = (type: DocumentTabType) => {
  switch (type) {
    case "canvas":
      return <SpaceDashboardOutlinedIcon />;
    case "storyboard":
      return <DashboardOutlinedIcon />;
    case "timeline":
      return <MovieOutlinedIcon />;
    case "workflow":
      return <AccountTreeOutlinedIcon />;
    case "application":
      return <DashboardCustomizeOutlinedIcon />;
    case "sketch":
      return <BrushOutlinedIcon />;
    case "svg":
      return <CategoryOutlinedIcon />;
    case "text":
      return <DescriptionOutlinedIcon />;
    case "script":
      return <RecordVoiceOverOutlinedIcon />;
    case "jsscript":
      return <DataObjectOutlinedIcon />;
    case "model3d":
      return <ViewInArOutlinedIcon />;
    case "game":
      return <SportsEsportsOutlinedIcon />;
  }
};

const SORT_OPTIONS: readonly {
  key: DocumentSortKey;
  labelKey: string;
  defaultLabel: string;
}[] = [
  {
    key: "updated",
    labelKey: "portal.documentsPage.sort.updated",
    defaultLabel: "Last updated"
  },
  {
    key: "name",
    labelKey: "portal.documentsPage.sort.name",
    defaultLabel: "Name A–Z"
  },
  {
    key: "type",
    labelKey: "portal.documentsPage.sort.type",
    defaultLabel: "Type"
  }
];

/** Real status metrics only — never repeat the type badge as a subtitle. */
const cardSummary = (doc: ProjectDocument): string => {
  const status = doc.status;
  if (!status) {
    return "";
  }
  switch (status.kind) {
    case "storyboard": {
      const shots = status.shots === 1 ? "1 shot" : `${status.shots} shots`;
      if (status.shots === 0) {
        return shots;
      }
      return `${shots} · ${status.stills}/${status.shots} stills · ${status.clips}/${status.shots} clips`;
    }
    case "script": {
      const lines = status.lines === 1 ? "line" : "lines";
      return `${status.lines} ${lines} · ${status.voiced} voiced`;
    }
    case "timeline": {
      const clips = status.clips === 1 ? "clip" : "clips";
      return `${status.clips} ${clips} · ${formatDuration(status.durationMs)}`;
    }
    default: {
      const exhaustive: never = status;
      return exhaustive;
    }
  }
};

/**
 * Show a concise progress pill only when it adds distinct completion status
 * without contradicting the subtitle or repeating timeline duration.
 */
const cardProgress = (
  doc: ProjectDocument
): ReturnType<typeof documentProgress> => {
  const status = doc.status;
  if (!status) {
    return null;
  }
  if (status.kind === "timeline") {
    return null;
  }
  if (status.kind === "storyboard") {
    if (status.shots === 0 || status.clips === 0) {
      return null;
    }
    return {
      label: `clips ${status.clips}/${status.shots}`,
      tone: status.clips === status.shots ? "done" : "rendering"
    };
  }
  return documentProgress(doc);
};

const timeValue = (iso: string): number => {
  const parsed = Date.parse(iso);
  return Number.isNaN(parsed) ? 0 : parsed;
};

const DocumentsPageInternal = () => {
  const { t } = useTranslation();
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down("sm"));
  const activeProjectId = useWorkspaceTabsStore(
    (state) => state.activeProjectId
  );
  const personalProjectId = useWorkspaceTabsStore(
    (state) => state.personalProjectId
  );
  const openTab = useWorkspaceTabsStore((state) => state.openTab);
  const authUserId = useAuth((state) => state.user?.id ?? null);

  const projectId =
    activeProjectId && activeProjectId !== LOOSE_PROJECT_ID
      ? activeProjectId
      : (personalProjectId ?? (authUserId ? `personal:${authUserId}` : null));

  const { data: projects } = useProjects();
  const activeProject = projects?.find((project) => project.id === projectId);
  const projectName =
    activeProject?.name ??
    t("pass3_34.projects.selector.personal", "Personal");

  const [category, setCategory] = useState<DocumentCategory>("all");
  const [search, setSearch] = useState("");
  const [sortBy, setSortBy] = useState<DocumentSortKey>("updated");
  const [viewMode, setViewMode] = useState<DocumentViewMode>("grid");
  const [sortMenuAnchor, setSortMenuAnchor] = useState<HTMLElement | null>(null);
  const [newMenuAnchor, setNewMenuAnchor] = useState<HTMLElement | null>(null);

  useEffect(() => {
    setCategory("all");
    setSearch("");
  }, [projectId]);

  const queryEnabled = Boolean(projectId);
  const documentsQuery = trpc.projects.documentPage.useQuery(
    { id: projectId ?? "", offset: 0, limit: DOCUMENT_PAGE_LIMIT },
    { enabled: queryEnabled, staleTime: STALE_TIME_MS }
  );
  const modelsQuery = trpc.assets.list.useQuery(
    {
      content_type: "model",
      project_id: projectId ?? "",
      page_size: ASSET_DOCUMENT_LIMIT
    },
    { enabled: queryEnabled, staleTime: STALE_TIME_MS, retry: false }
  );
  const svgsQuery = trpc.assets.list.useQuery(
    {
      content_type: "image/svg+xml",
      project_id: projectId ?? "",
      page_size: ASSET_DOCUMENT_LIMIT
    },
    { enabled: queryEnabled, staleTime: STALE_TIME_MS, retry: false }
  );
  const canvasesQuery = trpc.assets.list.useQuery(
    {
      content_type: CANVAS_MIME_TYPE,
      project_id: projectId ?? "",
      page_size: ASSET_DOCUMENT_LIMIT
    },
    { enabled: queryEnabled, staleTime: STALE_TIME_MS, retry: false }
  );

  const allDocuments = useMemo<UnifiedDocumentItem[]>(() => {
    const seen = new Set<string>();
    const items: UnifiedDocumentItem[] = [];

    for (const doc of documentsQuery.data?.documents ?? []) {
      const key = `${doc.type}:${doc.ref}`;
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      items.push({
        key,
        ref: doc.ref,
        tabType: doc.type,
        category: categoryForType(doc.type),
        name: doc.name,
        summary: cardSummary(doc),
        updatedAt: doc.updatedAt,
        progress: cardProgress(doc)
      });
    }

    for (const asset of modelsQuery.data?.assets ?? []) {
      const key = `model3d:${asset.id}`;
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      items.push({
        key,
        ref: asset.id,
        tabType: "model3d",
        category: "model3d",
        name: asset.name,
        summary: "",
        updatedAt: asset.updated_at ?? asset.created_at ?? "",
        progress: null
      });
    }

    for (const asset of svgsQuery.data?.assets ?? []) {
      const key = `svg:${asset.id}`;
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      items.push({
        key,
        ref: asset.id,
        tabType: "svg",
        category: "sketch",
        name: asset.name,
        summary: "",
        updatedAt: asset.updated_at ?? asset.created_at ?? "",
        progress: null
      });
    }

    for (const asset of canvasesQuery.data?.assets ?? []) {
      const key = `canvas:${asset.id}`;
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      items.push({
        key,
        ref: asset.id,
        tabType: "canvas",
        category: "canvas",
        name: canvasDisplayTitle(asset.name),
        summary: "",
        updatedAt: asset.updated_at ?? asset.created_at ?? "",
        progress: null
      });
    }

    items.sort((a, b) => timeValue(b.updatedAt) - timeValue(a.updatedAt));
    return items;
  }, [
    documentsQuery.data?.documents,
    modelsQuery.data?.assets,
    svgsQuery.data?.assets,
    canvasesQuery.data?.assets
  ]);

  const counts = useMemo<Record<DocumentCategory, number>>(() => {
    const next: Record<DocumentCategory, number> = {
      all: allDocuments.length,
      canvas: 0,
      storyboard: 0,
      timeline: 0,
      workflow: 0,
      app: 0,
      sketch: 0,
      script: 0,
      text: 0,
      model3d: 0,
      game: 0
    };
    for (const item of allDocuments) {
      next[item.category] += 1;
    }
    return next;
  }, [allDocuments]);

  const visibleCategories = useMemo(
    () =>
      CATEGORY_ORDER.filter(
        (itemCategory) =>
          itemCategory === "all" ||
          counts[itemCategory] > 0 ||
          category === itemCategory
      ),
    [category, counts]
  );

  const filteredDocuments = useMemo(() => {
    const needle = search.trim().toLowerCase();
    const matches = allDocuments.filter((item) => {
      if (category !== "all" && item.category !== category) {
        return false;
      }
      if (!needle) {
        return true;
      }
      const badge = typeBadgeLabel(item.tabType, t).toLowerCase();
      return (
        item.name.toLowerCase().includes(needle) ||
        item.summary.toLowerCase().includes(needle) ||
        badge.includes(needle)
      );
    });
    const sorted = [...matches];
    if (sortBy === "name") {
      sorted.sort((a, b) =>
        a.name.localeCompare(b.name, undefined, { sensitivity: "base" })
      );
    } else if (sortBy === "type") {
      sorted.sort((a, b) => {
        const typeDiff = typeBadgeLabel(a.tabType, t).localeCompare(
          typeBadgeLabel(b.tabType, t),
          undefined,
          { sensitivity: "base" }
        );
        if (typeDiff !== 0) {
          return typeDiff;
        }
        return timeValue(b.updatedAt) - timeValue(a.updatedAt);
      });
    } else {
      sorted.sort((a, b) => {
        const timeDiff = timeValue(b.updatedAt) - timeValue(a.updatedAt);
        if (timeDiff !== 0) {
          return timeDiff;
        }
        return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
      });
    }
    return sorted;
  }, [allDocuments, category, search, sortBy, t]);

  const activeSortOption =
    SORT_OPTIONS.find((option) => option.key === sortBy) ?? SORT_OPTIONS[0];
  const activeSortLabel = t(
    activeSortOption.labelKey,
    activeSortOption.defaultLabel
  );
  const sortMenuOpen = Boolean(sortMenuAnchor);

  const handleOpenSortMenu = useCallback(
    (event: MouseEvent<HTMLButtonElement>) => {
      setSortMenuAnchor(event.currentTarget);
    },
    []
  );

  const handleCloseSortMenu = useCallback(() => {
    setSortMenuAnchor(null);
  }, []);

  const handleSelectSort = useCallback((next: DocumentSortKey) => {
    setSortBy(next);
    setSortMenuAnchor(null);
  }, []);

  const handleViewModeChange = useCallback(
    (_event: MouseEvent<HTMLElement>, next: DocumentViewMode | null) => {
      if (next) {
        setViewMode(next);
      }
    },
    []
  );

  const handleOpenDocument = useCallback(
    (item: UnifiedDocumentItem) => {
      if (!projectId) {
        return;
      }
      openTab({
        type: item.tabType,
        ref: item.ref,
        title: item.name,
        projectId
      });
    },
    [openTab, projectId]
  );

  const handleOpenExamples = useCallback(() => {
    openPageTab("examples");
  }, []);

  const handleOpenNewMenu = useCallback(
    (event: MouseEvent<HTMLButtonElement>) => {
      setNewMenuAnchor(event.currentTarget);
    },
    []
  );

  const handleCloseNewMenu = useCallback(() => {
    setNewMenuAnchor(null);
  }, []);

  const handleClearFilters = useCallback(() => {
    setCategory("all");
    setSearch("");
  }, []);

  const isLoading =
    queryEnabled &&
    documentsQuery.isPending &&
    allDocuments.length === 0;

  return (
    <FlexColumn
      gap={isMobile ? SPACING.lg : SPACING.xl}
      sx={PROJECT_PAGE_CONTAINER_SX}
    >
      <ProjectPageHeader
        kicker={projectName}
        title={t("portal.documentsPage.title", "Documents")}
        compactMobile={isMobile}
        actions={
          isMobile ? (
            <TextLink
              asButton
              type="button"
              onClick={handleOpenExamples}
              sx={{ ...TYPOGRAPHY.sans.label, whiteSpace: "nowrap" }}
            >
              {t("portal.documentsPage.startFromExample", "Start from an example")} →
            </TextLink>
          ) : (
            <>
              <EditorButton
                variant="outlined"
                color="inherit"
                endIcon={<ArrowForwardIcon />}
                onClick={handleOpenExamples}
                sx={SECONDARY_BUTTON_SX}
              >
                {t("portal.documentsPage.startFromExample", "Start from an example")}
              </EditorButton>
              <EditorButton
                variant="contained"
                startIcon={<AddOutlinedIcon />}
                onClick={handleOpenNewMenu}
              >
                {t("portal.documentsPage.newDocument", "New")}
              </EditorButton>
            </>
          )
        }
      />

      <FlexRow
        align="center"
        gap={SPACING.md}
        sx={{ flexWrap: { xs: "wrap", md: "nowrap" }, minWidth: 0 }}
      >
        <Box sx={{ width: { xs: "100%", sm: SEARCH_INPUT_WIDTH }, flexShrink: 0 }}>
          <FieldDensityContext.Provider value="compact">
            <SearchInput
              value={search}
              onChange={setSearch}
              placeholder={t(
                "portal.documentsPage.searchPlaceholder",
                "Search documents"
              )}
              ariaLabel={t(
                "portal.documentsPage.searchPlaceholder",
                "Search documents"
              )}
              fullWidth
            />
          </FieldDensityContext.Provider>
        </Box>

        <FlexRow
          align="center"
          gap={SPACING.xs}
          role="group"
          aria-label={t("portal.documentsPage.filterLabel", "Document type filters")}
          sx={{
            flex: { xs: "1 1 100%", sm: "1 1 auto", md: "1 1 0%" },
            minWidth: 0,
            // A phone keeps the chips on one strip that scrolls sideways
            // instead of stacking two rows above the list.
            flexWrap: { xs: "nowrap", sm: "wrap", md: "nowrap" },
            overflowX: { xs: "auto", sm: "visible", md: "auto" },
            scrollbarWidth: "none",
            "&::-webkit-scrollbar": { display: "none" },
            "& > *": { flexShrink: 0 }
          }}
        >
          {visibleCategories.map((itemCategory) => {
            const label = categoryLabel(itemCategory, t);
            const count = counts[itemCategory];
            return (
              <Chip
                key={itemCategory}
                compact
                // A phone gives each filter a 36px tap height.
                sx={isMobile ? { height: CONTROL.height.lg } : undefined}
                active={category === itemCategory}
                onClick={() => setCategory(itemCategory)}
                label={
                  <FlexRow component="span" align="center" gap={SPACING.xs}>
                    <span>{label}</span>
                    <Caption
                      component="span"
                      color="inherit"
                      sx={{ opacity: 0.75 }}
                    >
                      {count}
                    </Caption>
                  </FlexRow>
                }
              />
            );
          })}
        </FlexRow>

        {allDocuments.length > 0 && (
          <FlexRow
            align="center"
            gap={SPACING.xs}
            sx={{ ml: "auto", flexShrink: 0 }}
          >
            <EditorButton
              variant="outlined"
              color="inherit"
              density="compact"
              endIcon={<KeyboardArrowDownOutlinedIcon />}
              aria-haspopup="menu"
              aria-expanded={sortMenuOpen}
              aria-label={t(
                "portal.documentsPage.sort.ariaLabel",
                "Sort documents: {{sort}}",
                { sort: activeSortLabel }
              )}
              onClick={handleOpenSortMenu}
              sx={SECONDARY_BUTTON_SX}
            >
              {activeSortLabel}
            </EditorButton>
            <ToggleGroup
              segmented
              exclusive
              size="small"
              value={viewMode}
              onChange={handleViewModeChange}
              aria-label={t("portal.documentsPage.view.ariaLabel", "View mode")}
            >
              <ToggleOption
                value="grid"
                aria-label={t("portal.documentsPage.view.grid", "Grid view")}
              >
                <Tooltip title={t("portal.documentsPage.view.grid", "Grid view")}>
                  <Box component="span" sx={{ display: "inline-flex" }}>
                    <GridViewOutlinedIcon fontSize="small" />
                  </Box>
                </Tooltip>
              </ToggleOption>
              <ToggleOption
                value="list"
                aria-label={t("portal.documentsPage.view.list", "List view")}
              >
                <Tooltip title={t("portal.documentsPage.view.list", "List view")}>
                  <Box component="span" sx={{ display: "inline-flex" }}>
                    <ViewListOutlinedIcon fontSize="small" />
                  </Box>
                </Tooltip>
              </ToggleOption>
            </ToggleGroup>
          </FlexRow>
        )}
      </FlexRow>

      {documentsQuery.error && (
        <ErrorBanner
          report={{
            source: "operation-failure",
            summary: t(
              "portal.documentsPage.loadFailed",
              "Could not load project documents"
            ),
            errorText: documentsQuery.error.message
          }}
          onRetry={() => void documentsQuery.refetch()}
        >
          {documentsQuery.error.message}
        </ErrorBanner>
      )}

      {isLoading ? (
        <FlexRow align="center" justify="center" sx={{ py: SPACING.xxxl }}>
          <LoadingSpinner
            text={t("portal.documentsPage.loading", "Loading documents…")}
          />
        </FlexRow>
      ) : allDocuments.length === 0 && !documentsQuery.error ? (
        <FlexColumn align="center" gap={SPACING.md} sx={{ py: SPACING.xl }}>
          <EmptyState
            variant="empty"
            icon={<DescriptionOutlinedIcon />}
            title={t(
              "portal.documentsPage.emptyTitle",
              "No documents in {{project}} yet",
              { project: projectName }
            )}
            description={t(
              "portal.documentsPage.emptyDescription",
              "Create a new document or start from a ready-made example."
            )}
          />
          <FlexRow align="center" justify="center" gap={SPACING.sm} wrap>
            <EditorButton
              variant="contained"
              startIcon={<AddOutlinedIcon />}
              onClick={handleOpenNewMenu}
            >
              {t("portal.documentsPage.newDocument", "New")}
            </EditorButton>
            <EditorButton
              variant="outlined"
              color="inherit"
              endIcon={<ArrowForwardIcon />}
              onClick={handleOpenExamples}
              sx={SECONDARY_BUTTON_SX}
            >
              {t(
                "portal.documentsPage.startFromExample",
                "Start from an example"
              )}
            </EditorButton>
          </FlexRow>
        </FlexColumn>
      ) : filteredDocuments.length === 0 ? (
        <EmptyState
          variant="no-results"
          title={t(
            "portal.documentsPage.noMatchesTitle",
            "No matching documents in {{project}}",
            { project: projectName }
          )}
          description={t(
            "portal.documentsPage.noMatchesDescription",
            "Try a different search or clear your active filters."
          )}
          actionText={t("portal.documentsPage.clearFilters", "Clear filters")}
          onAction={handleClearFilters}
        />
      ) : viewMode === "list" ? (
        <ListGroup
          compact
          flush
          role="list"
          aria-label={t("portal.documentsPage.listLabel", "Project documents")}
          sx={DOCUMENT_LIST_SX}
        >
          {filteredDocuments.map((doc) => {
            const typeLabel = typeBadgeLabel(doc.tabType, t);
            const updatedLabel = doc.updatedAt
              ? t("portal.documentsPage.updated", "Updated {{time}}", {
                  time: relativeTime(doc.updatedAt)
                })
              : "";
            return (
              <Box
                key={doc.key}
                component="li"
                role="listitem"
                sx={{
                  listStyle: "none",
                  "&:not(:last-of-type)": {
                    borderBottom: "1px solid",
                    borderColor: "divider"
                  }
                }}
              >
                <ListItemButton
                  onClick={() => handleOpenDocument(doc)}
                  aria-label={doc.name}
                  sx={DOCUMENT_LIST_ROW_SX}
                >
                  <Tooltip title={typeLabel}>
                    <Box component="span" sx={TYPE_ICON_SX} aria-hidden>
                      {documentTypeIcon(doc.tabType)}
                    </Box>
                  </Tooltip>
                  <FlexColumn sx={{ flex: 1, minWidth: 0 }}>
                    <TruncatedText
                      component="div"
                      sx={{ ...TYPOGRAPHY.sans.label, color: "text.primary" }}
                    >
                      {doc.name}
                    </TruncatedText>
                    {doc.summary && (
                      <Caption
                        color="secondary"
                        sx={{ display: { xs: "block", md: "none" }, minWidth: 0 }}
                      >
                        {doc.summary}
                      </Caption>
                    )}
                  </FlexColumn>
                  {doc.summary && (
                    <Caption
                      color="secondary"
                      sx={{
                        display: { xs: "none", md: "inline" },
                        whiteSpace: "nowrap",
                        flexShrink: 0
                      }}
                    >
                      {doc.summary}
                    </Caption>
                  )}
                  {doc.progress && (
                    <StatusPill
                      tone={doc.progress.tone}
                      sx={BORDERLESS_PILL_SX}
                    >
                      {doc.progress.label}
                    </StatusPill>
                  )}
                  <Caption
                    color="secondary"
                    sx={{
                      display: { xs: "none", sm: "inline" },
                      whiteSpace: "nowrap",
                      flexShrink: 0
                    }}
                  >
                    {typeLabel}
                  </Caption>
                  {updatedLabel && (
                    <Caption
                      color="secondary"
                      sx={{ whiteSpace: "nowrap", flexShrink: 0 }}
                    >
                      {updatedLabel}
                    </Caption>
                  )}
                </ListItemButton>
              </Box>
            );
          })}
        </ListGroup>
      ) : (
        <AutoGrid
          minItemWidth={CARD_MIN_WIDTH}
          gap={SPACING.md}
          role="list"
          aria-label={t("portal.documentsPage.listLabel", "Project documents")}
          sx={{ width: "100%" }}
        >
          {filteredDocuments.map((doc) => {
            const typeLabel = typeBadgeLabel(doc.tabType, t);
            const updatedLabel = doc.updatedAt
              ? t("portal.documentsPage.updated", "Updated {{time}}", {
                  time: relativeTime(doc.updatedAt)
                })
              : "";
            return (
              <Box
                key={doc.key}
                role="listitem"
                sx={{ width: "100%", minWidth: 0, display: "flex" }}
              >
                <Card
                  variant="outlined"
                  radius="lg"
                  padding={SPACING.lg}
                  clickable
                  hoverable
                  onClick={() => handleOpenDocument(doc)}
                  aria-label={doc.name}
                  sx={DOCUMENT_CARD_SX}
                >
                  <FlexRow
                    fullWidth
                    align="center"
                    gap={SPACING.sm}
                    sx={{ minWidth: 0 }}
                  >
                    <Tooltip title={typeLabel}>
                      <Box component="span" sx={TYPE_ICON_SX} aria-hidden>
                        {documentTypeIcon(doc.tabType)}
                      </Box>
                    </Tooltip>
                    <TruncatedText
                      component="div"
                      sx={{
                        ...TYPOGRAPHY.sans.label,
                        color: "text.primary",
                        flex: 1,
                        minWidth: 0
                      }}
                    >
                      {doc.name}
                    </TruncatedText>
                    {doc.progress && (
                      <StatusPill
                        tone={doc.progress.tone}
                        sx={BORDERLESS_PILL_SX}
                      >
                        {doc.progress.label}
                      </StatusPill>
                    )}
                  </FlexRow>

                  {doc.summary && (
                    <Caption color="secondary" sx={{ minWidth: 0 }}>
                      {doc.summary}
                    </Caption>
                  )}

                  {updatedLabel && (
                    <Caption color="secondary">{updatedLabel}</Caption>
                  )}
                </Card>
              </Box>
            );
          })}
        </AutoGrid>
      )}

      <ContextMenu
        open={sortMenuOpen}
        anchorEl={sortMenuAnchor}
        onClose={handleCloseSortMenu}
        anchorOrigin={{ vertical: "bottom", horizontal: "right" }}
        transformOrigin={{ vertical: "top", horizontal: "right" }}
      >
        {SORT_OPTIONS.map((option) => (
          <MenuItemPrimitive
            key={option.key}
            checkable="radio"
            checked={sortBy === option.key}
            label={t(option.labelKey, option.defaultLabel)}
            onClick={() => handleSelectSort(option.key)}
          />
        ))}
      </ContextMenu>

      <OpenMenu
        anchorEl={newMenuAnchor}
        open={Boolean(newMenuAnchor)}
        onClose={handleCloseNewMenu}
      />
    </FlexColumn>
  );
};

export const DocumentsPage = memo(DocumentsPageInternal);
export default DocumentsPage;
