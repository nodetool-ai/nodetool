/** @jsxImportSource @emotion/react */
import { css } from "@emotion/react";
import { useTheme } from "@mui/material/styles";
import type { Theme } from "@mui/material/styles";
import {
  isValidElement,
  memo,
  useCallback,
  useMemo,
  useRef,
  useState
} from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useTranslation } from "react-i18next";
import { SearchIcon, ClearIcon } from "@nodetool-ai/ui/icons";

import {
  Box,
  thinScrollbarStyles,
  MOTION,
  FONT_WEIGHT,
  BORDER_RADIUS,
  SPACING,
  getSpacingPx,
  reducedMotion,
  PanelHeader,
  EmptyState,
  ScrollArea,
  TabGroup,
  type TabItem
} from "../ui_primitives";
import NodeLibraryRow from "./NodeLibraryRow";
import NodeInfo from "./NodeInfo";
import FavoritesTiles from "./FavoritesTiles";
import HistoryTilesPanel from "./HistoryTilesPanel";
import MissingKeyNodesNotice from "./MissingKeyNodesNotice";
import NodeProviderFilter, { type NodeProviderOption } from "./NodeProviderFilter";
import useMetadataStore from "../../stores/MetadataStore";
import useNodeMenuStore from "../../stores/NodeMenuStore";
import usePendingNodeCreateStore from "../../stores/PendingNodeCreateStore";
import { useFavoriteNodesStore } from "../../stores/FavoriteNodesStore";
import { useRecentNodesStore } from "../../stores/RecentNodesStore";
import { useNodeProviderFilter } from "../../hooks/useNodeProviderFilter";
import { serializeDragData } from "../../lib/dragdrop";
import { useDragDropStore } from "../../lib/dragdrop/store";
import { rankSearchNodes } from "../../utils/nodeSearch";
import {
  LOCAL_PROVIDER_ID,
  getNodeProviderId,
  getNodeProviderName
} from "../../utils/nodeProvider";
import {
  filterNodesForCategory,
  NODE_SUBCATEGORIES,
  getNodeSubcategory,
  getTopLevelCategory
} from "../../config/quickAccessCategories";
import type { NodeCategoryId } from "../../stores/PanelStore";
import type { NodeMetadata } from "../../stores/ApiTypes";

const ROW_HEIGHT = 40;

const styles = (theme: Theme, isMobile: boolean) =>
  css({
    "&.nl-root": {
      display: "flex",
      flexDirection: "column",
      width: "100%",
      height: "100%",
      minHeight: 0,
      overflow: "hidden"
    },

    ".nl-search": {
      display: "flex",
      alignItems: "center",
      gap: theme.spacing(SPACING.xs),
      margin: theme.spacing(
        SPACING.none,
        isMobile ? SPACING.xs : SPACING.lg,
        SPACING.xs,
        isMobile ? SPACING.xs : SPACING.lg
      ),
      padding: theme.spacing(SPACING.xs, SPACING.xs),
      borderRadius: BORDER_RADIUS.md,
      backgroundColor: theme.vars.palette.c_overlay_subtle,
      border: "1px solid transparent",
      transition: `border-color ${MOTION.fast}`,
      ...reducedMotion({ transition: MOTION.none }),
      "&:hover": {
        borderColor: theme.vars.palette.divider
      },
      "&:focus-within": {
        borderColor: theme.vars.palette.primary.main,
        outline: `1px solid ${theme.vars.palette.primary.main}`
      },
      "& .nl-search-icon": {
        fontSize: 17,
        "--nt-icon-size": "17px",
        color: theme.vars.palette.text.secondary,
        flexShrink: 0
      },
      "& input": {
        flex: 1,
        minWidth: 0,
        background: "transparent",
        border: "none",
        outline: "none",
        color: theme.vars.palette.text.primary,
        fontFamily: theme.fontFamily1,
        fontSize: theme.fontSizeSmall
      },
      "& .nl-search-clear": {
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        padding: getSpacingPx(SPACING.micro),
        minWidth: 24,
        minHeight: 24,
        border: "none",
        background: "transparent",
        borderRadius: BORDER_RADIUS.sm,
        color: theme.vars.palette.text.secondary,
        cursor: "pointer",
        "&:hover": { color: theme.vars.palette.text.primary },
        "&:focus-visible": {
          outline: `2px solid ${theme.vars.palette.primary.main}`,
          outlineOffset: -2
        },
        "& svg": { fontSize: 15, "--nt-icon-size": "15px" }
      }
    },

    ".nl-kbd": {
      display: "inline-flex",
      alignItems: "center",
      justifyContent: "center",
      padding: `${getSpacingPx(SPACING.micro)} ${getSpacingPx(SPACING.sm)}`, // was 1px 6px
      height: "18px",
      borderRadius: BORDER_RADIUS.sm,
      backgroundColor: theme.vars.palette.action.hover,
      border: `1px solid ${theme.vars.palette.divider}`,
      color: theme.vars.palette.text.secondary,
      fontSize: "var(--fontSizeSmaller)",
      fontWeight: FONT_WEIGHT.semibold,
      lineHeight: 1,
      flexShrink: 0
    },

    ".nl-missing-key": {
      margin: theme.spacing(
        SPACING.none,
        isMobile ? SPACING.xs : SPACING.lg,
        SPACING.xs,
        isMobile ? SPACING.xs : SPACING.lg
      )
    },

    ".nl-body": {
      display: "flex",
      flexDirection: "column",
      flex: 1,
      minHeight: 0,
      borderTop: `1px solid ${theme.vars.palette.divider}`
    },
    ".nl-browse": {
      display: "flex",
      flex: 1,
      minHeight: 0
    },
    ".nl-info": {
      flex: "0 0 128px",
      display: "flex",
      height: 128,
      overflow: "hidden",
      borderTop: `1px solid ${theme.vars.palette.divider}`,
      // NodeInfo pins its own width/maxHeight for the floating menu; here it
      // fills the width and scrolls within this fixed-height bottom strip, so
      // the node list above keeps the rest of the height.
      "& > div": {
        width: "100% !important",
        height: "128px",
        maxHeight: "128px",
        flex: 1,
        minHeight: 0
      }
    },
    ".nl-info-empty": {
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      textAlign: "center",
      padding: theme.spacing(SPACING.lg),
      color: theme.vars.palette.text.secondary,
      fontSize: "var(--fontSizeSmall)",
      lineHeight: 1.5
    },

    ".nl-rail": {
      width: isMobile ? "116px" : "136px",
      maxWidth: "38%",
      flexShrink: 0,
      padding: theme.spacing(
        SPACING.xs,
        SPACING.xs,
        SPACING.xs,
        isMobile ? SPACING.xs : SPACING.lg
      ),
      "& .MuiTabs-scroller": thinScrollbarStyles(theme),
      "& .MuiTabs-flexContainer": { gap: getSpacingPx(SPACING.micro) },
      // The selected row draws its own bar, so the sliding indicator goes.
      "& .MuiTabs-indicator": { display: "none" },
      "& .MuiTab-root": {
        position: "relative",
        justifyContent: "flex-start",
        gap: theme.spacing(SPACING.xs),
        width: "100%",
        maxWidth: "none",
        minHeight: 0,
        padding: theme.spacing(SPACING.xs),
        borderRadius: BORDER_RADIUS.md,
        color: theme.vars.palette.text.secondary,
        lineHeight: 1.2,
        textAlign: "left",
        transition: `${MOTION.background}, color ${MOTION.fast}`,
        ...reducedMotion({ transition: MOTION.none }),
        "& .MuiTab-iconWrapper": {
          display: "inline-flex",
          flexShrink: 0,
          margin: 0,
          "& svg": { fontSize: "var(--fontSizeBig)", "--nt-icon-size": "var(--fontSizeBig)" }
        },
        "& .tab-group-label": {
          flex: 1,
          minWidth: 0,
          whiteSpace: "nowrap",
          overflow: "hidden",
          textOverflow: "ellipsis"
        },
        "& .tab-group-count": {
          marginLeft: 0,
          color: "inherit",
          opacity: 0.7
        },
        "&:hover": {
          backgroundColor: theme.vars.palette.action.hover,
          color: theme.vars.palette.text.primary
        },
        "&.Mui-selected": {
          backgroundColor: theme.vars.palette.action.selected,
          color: theme.vars.palette.text.primary,
          "& .tab-group-count": { color: "inherit" },
          "& .MuiTab-iconWrapper svg": {
            color: theme.vars.palette.primary.main
          },
          "&::before": {
            content: '""',
            position: "absolute",
            left: 0,
            top: "22%",
            bottom: "22%",
            width: "2px",
            borderRadius: `0 ${BORDER_RADIUS.xs} ${BORDER_RADIUS.xs} 0`,
            backgroundColor: theme.vars.palette.primary.main
          }
        },
        "&.Mui-focusVisible": {
          outline: `2px solid ${theme.vars.palette.primary.main}`,
          outlineOffset: "-2px"
        }
      }
    },

    ".nl-list": {
      flex: 1,
      minWidth: 0,
      overflowY: "auto",
      padding: theme.spacing(
        SPACING.xs,
        isMobile ? SPACING.xs : SPACING.lg,
        SPACING.xs,
        SPACING.xs
      ),
      ...thinScrollbarStyles(theme)
    },

    ".nl-footer": {
      display: "flex",
      alignItems: "center",
      justifyContent: "space-between",
      padding: theme.spacing(SPACING.xs, isMobile ? SPACING.sm : SPACING.lg),
      borderTop: `1px solid ${theme.vars.palette.divider}`,
      color: theme.vars.palette.text.secondary,
      fontSize: "var(--fontSizeSmall)"
    },
    ".nl-footer-hint": {
      display: "inline-flex",
      alignItems: "center",
      gap: theme.spacing(SPACING.xs)
    }
  });

type NodeLibraryView = "all" | "favorites" | "recent";

interface NodeLibraryProps {
  activeSubcategory: NodeCategoryId;
  onSubcategoryChange: (id: NodeCategoryId) => void;
  onClose?: () => void;
  isMobile?: boolean;
}

/**
 * Two-column node browser shown in the left panel's "Nodes" view, with top
 * sub-tabs for All, Favorites, and Recent nodes. In the All view, a category
 * rail with per-family counts sits beside a filtered, virtualized node list.
 */
const NodeLibrary = memo<NodeLibraryProps>(
  ({ activeSubcategory, onSubcategoryChange, onClose, isMobile = false }) => {
    const { t } = useTranslation();
    const theme = useTheme();
    const cssStyles = useMemo(() => styles(theme, isMobile), [theme, isMobile]);
    const [viewMode, setViewMode] = useState<NodeLibraryView>("all");
    const [query, setQuery] = useState("");
    const [providerId, setProviderId] = useState<string | null>(null);
    const [hoveredType, setHoveredType] = useState<string | null>(null);
    const searchRef = useRef<HTMLInputElement>(null);
    const scrollRef = useRef<HTMLDivElement>(null);

    const category =
      getNodeSubcategory(activeSubcategory) ?? NODE_SUBCATEGORIES[0];
    const metadataRecord = useMetadataStore((s) => s.metadata);

    const requestCreate = usePendingNodeCreateStore((s) => s.requestCreate);
    const setDragToCreate = useNodeMenuStore((state) => state.setDragToCreate);
    const setActiveDrag = useDragDropStore((s) => s.setActiveDrag);
    const clearDrag = useDragDropStore((s) => s.clearDrag);
    const favorites = useFavoriteNodesStore((s) => s.favorites);
    const recentNodes = useRecentNodesStore((s) => s.recentNodes);
    const { needsMissingKey, showNodesWithoutKey } = useNodeProviderFilter();

    const recentCount = useMemo(
      () => recentNodes.filter((r) => Boolean(metadataRecord[r.nodeType])).length,
      [recentNodes, metadataRecord]
    );

    const viewTabs = useMemo<TabItem[]>(
      () => [
        {
          value: "all",
          label: t("nodeLibrary.categories.all", "All")
        },
        {
          value: "favorites",
          label: t("nodeLibrary.categories.favorites", "Favorites"),
          count: favorites.length > 0 ? favorites.length : undefined
        },
        {
          value: "recent",
          label: t("nodeLibrary.categories.recent", "Recent"),
          count: recentCount > 0 ? recentCount : undefined
        }
      ],
      [favorites.length, recentCount, t]
    );

    const handleViewModeChange = useCallback((next: string) => {
      if (next === "all" || next === "favorites" || next === "recent") {
        setViewMode(next);
      }
    }, []);

    // Hidden nodes stay runnable but never appear in the palette, so the
    // rail counts must leave them out to match the listed rows. Nodes whose
    // provider has no API key are left out the same way unless the user
    // chose to see them.
    const allNodes = useMemo(
      () =>
        Object.values(metadataRecord).filter(
          (node) =>
            !node.hidden && (showNodesWithoutKey || !needsMissingKey(node))
        ),
      [metadataRecord, showNodesWithoutKey, needsMissingKey]
    );

    // The provider list holds every provider with listed nodes, so it stays
    // the same across categories. Counts are for the active category.
    const unfilteredCategoryNodes = useMemo(
      () => filterNodesForCategory(category, allNodes),
      [category, allNodes]
    );

    const providerOptions = useMemo<NodeProviderOption[]>(() => {
      const categoryCounts = new Map<string, number>();
      for (const node of unfilteredCategoryNodes) {
        const id = getNodeProviderId(node.namespace);
        categoryCounts.set(id, (categoryCounts.get(id) ?? 0) + 1);
      }
      const ids = new Set(allNodes.map((node) => getNodeProviderId(node.namespace)));
      const options = [...ids].map((id) => ({
        id,
        label:
          id === LOCAL_PROVIDER_ID
            ? t("nodeLibrary.localProvider")
            : getNodeProviderName(id),
        count: categoryCounts.get(id) ?? 0
      }));
      return options.sort((a, b) =>
        a.id === LOCAL_PROVIDER_ID
          ? -1
          : b.id === LOCAL_PROVIDER_ID
            ? 1
            : a.label.localeCompare(b.label)
      );
    }, [allNodes, unfilteredCategoryNodes, t]);

    // A provider whose nodes left the list (its key was removed) stops
    // filtering instead of leaving an empty library.
    const activeProviderId = providerOptions.some((o) => o.id === providerId)
      ? providerId
      : null;

    const providerNodes = useMemo(
      () =>
        activeProviderId === null
          ? allNodes
          : allNodes.filter(
              (node) => getNodeProviderId(node.namespace) === activeProviderId
            ),
      [allNodes, activeProviderId]
    );

    const counts = useMemo(() => {
      const map = {} as Record<NodeCategoryId, number>;
      for (const sub of NODE_SUBCATEGORIES) {
        map[sub.id] = 0;
      }
      for (const node of providerNodes) {
        for (const sub of NODE_SUBCATEGORIES) {
          if (sub.filter(node)) {
            map[sub.id]++;
          }
        }
      }
      return map;
    }, [providerNodes]);

    const recentNodeTypes = useMemo(
      () => recentNodes.map((node) => node.nodeType),
      [recentNodes]
    );

    const categoryNodes = useMemo(
      () =>
        activeProviderId === null
          ? unfilteredCategoryNodes
          : unfilteredCategoryNodes.filter(
              (node) => getNodeProviderId(node.namespace) === activeProviderId
            ),
      [activeProviderId, unfilteredCategoryNodes]
    );

    // Smart ranking (prefix + BM25 + fuzzy matching, with recency and
    // quick-action boosts) — used even when the query is empty so the default
    // browse order surfaces recent and common nodes ahead of a flat list.
    const nodes = useMemo(
      () => rankSearchNodes(categoryNodes, query, recentNodeTypes),
      [categoryNodes, query, recentNodeTypes]
    );

    // The info box follows the hovered row; with nothing hovered it shows a
    // helper hint instead of details.
    const infoNode = useMemo(() => {
      if (!hoveredType) {
        return null;
      }
      return nodes.find((n) => n.node_type === hoveredType) ?? null;
    }, [nodes, hoveredType]);

    const virtualizer = useVirtualizer({
      count: nodes.length,
      getScrollElement: () => scrollRef.current,
      estimateSize: () => ROW_HEIGHT,
      overscan: theme.virtualScroll.overscan.small
    });

    const handleDragStart = useCallback(
      (node: NodeMetadata, event: React.DragEvent<HTMLDivElement>) => {
        setDragToCreate(true);
        serializeDragData(
          { type: "create-node", payload: node },
          event.dataTransfer
        );
        event.dataTransfer.effectAllowed = "copyMove";
        setActiveDrag({ type: "create-node", payload: node });
      },
      [setDragToCreate, setActiveDrag]
    );

    const handleDragEnd = useCallback(() => {
      setDragToCreate(false);
      clearDrag();
    }, [setDragToCreate, clearDrag]);

    const handleNodeClick = useCallback(
      (node: NodeMetadata) => requestCreate(node),
      [requestCreate]
    );

    const handleNodeHover = useCallback(
      (node: NodeMetadata) => setHoveredType(node.node_type),
      []
    );

    const handleListLeave = useCallback(() => setHoveredType(null), []);

    const railTabs = useMemo<TabItem[]>(
      () =>
        NODE_SUBCATEGORIES.map((sub) => ({
          value: sub.id,
          label: t(`nodeLibrary.categories.${sub.id}`, { defaultValue: sub.label }),
          icon: isValidElement(sub.icon) ? sub.icon : undefined,
          count: counts[sub.id] ?? 0
        })),
      [counts, t]
    );

    const handleRailChange = useCallback(
      (id: string) => {
        const sub = NODE_SUBCATEGORIES.find((item) => item.id === id);
        if (sub) {
          onSubcategoryChange(sub.id);
        }
      },
      [onSubcategoryChange]
    );

    const headerCount =
      viewMode === "all"
        ? nodes.length
        : viewMode === "favorites"
          ? favorites.length
          : recentCount;

    return (
      <div css={cssStyles} className="nl-root">
        {!isMobile && (
          <PanelHeader
            title={t("nodeLibrary.title")}
            count={headerCount}
            docsTopic="nodes"
            description={getTopLevelCategory("nodes").description}
            onClose={onClose}
          />
        )}

        <TabGroup
          size="small"
          aria-label={t("nodeLibrary.viewModeLabel", "Node views")}
          tabs={viewTabs}
          value={viewMode}
          onChange={handleViewModeChange}
          sx={{
            borderBottom: 1,
            borderColor: "divider",
            flexShrink: 0,
            mb: viewMode === "all" ? SPACING.xs : 0
          }}
        />

        {viewMode === "favorites" ? (
          <ScrollArea fullHeight sx={{ flex: 1, minHeight: 0 }}>
            <FavoritesTiles showEmpty hideHeader />
          </ScrollArea>
        ) : viewMode === "recent" ? (
          <Box sx={{ flex: 1, minHeight: 0, overflow: "hidden" }}>
            <HistoryTilesPanel />
          </Box>
        ) : (
          <>
            <div className="nl-search">
              <SearchIcon className="nl-search-icon" />
              <input
                ref={searchRef}
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t("nodeLibrary.search")}
                aria-label={t("nodeLibrary.search")}
              />
              {query && (
                <button
                  type="button"
                  className="nl-search-clear"
                  onClick={() => setQuery("")}
                  aria-label={t("nodeLibrary.clearSearch")}
                >
                  <ClearIcon />
                </button>
              )}
              {providerOptions.length > 1 && (
                <NodeProviderFilter
                  options={providerOptions}
                  totalCount={unfilteredCategoryNodes.length}
                  value={activeProviderId}
                  onChange={setProviderId}
                />
              )}
            </div>

            <MissingKeyNodesNotice className="nl-missing-key" />

            <div className="nl-body">
              <div className="nl-browse">
                <TabGroup
                  className="nl-rail"
                  orientation="vertical"
                  size="small"
                  aria-label={t("nodeLibrary.categoriesLabel")}
                  tabs={railTabs}
                  value={activeSubcategory}
                  onChange={handleRailChange}
                />

                {nodes.length === 0 ? (
                  <div className="nl-list">
                    <EmptyState
                      size="small"
                      variant="no-results"
                      title={t("nodeLibrary.noMatches")}
                    />
                  </div>
                ) : (
                  <div
                    className="nl-list"
                    ref={scrollRef}
                    onMouseLeave={handleListLeave}
                  >
                    <div
                      style={{
                        height: virtualizer.getTotalSize(),
                        width: "100%",
                        position: "relative"
                      }}
                    >
                      {virtualizer.getVirtualItems().map((vi) => (
                        <div
                          key={vi.key}
                          style={{
                            position: "absolute",
                            top: 0,
                            left: 0,
                            width: "100%",
                            height: vi.size,
                            transform: `translateY(${vi.start}px)`
                          }}
                        >
                          <NodeLibraryRow
                            node={nodes[vi.index]}
                            onDragStart={handleDragStart}
                            onDragEnd={handleDragEnd}
                            onClick={handleNodeClick}
                            onHover={handleNodeHover}
                          />
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {infoNode && (
                <div className="nl-info">
                  <NodeInfo nodeMetadata={infoNode} showConnections={false} />
                </div>
              )}
            </div>

            <div className="nl-footer">
              <span>{category.label}</span>
              {!isMobile && (
                <span className="nl-footer-hint">
                  <span className="nl-kbd">{t("nodeLibrary.drag")}</span> {t("nodeLibrary.toAdd")}
                </span>
              )}
            </div>
          </>
        )}
      </div>
    );
  }
);

NodeLibrary.displayName = "NodeLibrary";

export default NodeLibrary;
