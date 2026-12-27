/** @jsxImportSource @emotion/react */
import { css } from "@emotion/react";
import React, {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState
} from "react";
import { useTranslation } from "react-i18next";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useSettingsStore } from "../../stores/SettingsStore";
import useAssets from "../../serverState/useAssets";
import { Asset } from "../../stores/ApiTypes";
import AssetGridRow from "./AssetGridRow";
import {
  calculateGridDimensions,
  getAssetGroup,
  prepareItems,
  calculateRowCount,
  getItemsForRow,
  isAssetItem,
  DIVIDER_HEIGHT
} from "./assetGridUtils";
import { useAssetSelection } from "../../hooks/assets/useAssetSelection";
import useContextMenuStore from "../../stores/ContextMenuStore";
import { useTheme } from "@mui/material/styles";
import type { Theme } from "@mui/material/styles";
import { useAssetGridStore } from "../../stores/AssetGridStore";
import AssetListView from "./AssetListView";
import { assetTypeLabel } from "./assetTypeLabels";
import {
  BORDER_RADIUS,
  EmptyState,
  FlexColumn,
  LoadingSpinner,
  MOTION,
  getSpacingPx,
  snapSpacing,
  SPACING,
  SPACING_PX,
  focusRing,
  thinScrollbarStyles
} from "../ui_primitives";

const styles = (theme: Theme) =>
  css({
    "&": {
      position: "relative",
      flex: 1,
      height: "100%",
      minHeight: 0,
      overflow: "hidden",
      paddingBottom: getSpacingPx(SPACING.md),
      display: "flex",
      flexDirection: "column"
    },
    ".asset-list": {
      flex: 1,
      minHeight: 0,
      marginTop: getSpacingPx(SPACING.sm),
      overflow: "auto",
      ...thinScrollbarStyles(theme)
    },
    // Room below the last row for the background context menu and drops.
    // Padding also sets the list's smallest height: 14em kept the list taller
    // than a phone sheet's grid area, so the bottom row was clipped.
    ".autosizer-list": {
      paddingBottom: getSpacingPx(SPACING.xxxl)
    },
    ".content-type-header": {
      width: "100%",
      cursor: "pointer",
      userSelect: "none",
      borderRadius: BORDER_RADIUS.md,
      transition: MOTION.background,
      "&:hover": {
        backgroundColor: theme.vars.palette.action.hover
      },
      "&:focus-visible": focusRing(theme)
    },
    ".loading-more": {
      flexShrink: 0,
      paddingTop: getSpacingPx(SPACING.sm)
    }
  });

// Constant, so `memo(AssetGridRow)` actually hits — a literal at the call site
// gave every visible row a new `style` object on every render.
const ROW_STYLE: React.CSSProperties = { width: "100%", height: "100%" };

interface AssetGridContentProps {
  itemSpacing?: number;
  assets?: Asset[];
  isHorizontal?: boolean;
  onDoubleClick?: (asset: Asset) => void;
  /** Hide the type group divider when only a single asset group is visible. */
  hideSingleGroupHeader?: boolean;
}

const AssetGridContent: React.FC<AssetGridContentProps> = memo(({
  itemSpacing = SPACING_PX.micro,
  assets: propAssets,
  isHorizontal,
  onDoubleClick,
  hideSingleGroupHeader = false
}) => {
  const resolvedItemSpacing = snapSpacing(itemSpacing / 4) * 4;
  const { t } = useTranslation("translation", {
    keyPrefix: "i18n-next42-assets-grid"
  });
  const {
    folderFilesFiltered,
    isLoading,
    isLoadingMore,
    error,
    refetchAssets
  } = useAssets();
  const assetItemSize = useSettingsStore(
    (state) => state.settings.assetItemSize
  );
  const favoritesOnly = useAssetGridStore((state) => state.favoritesOnly);

  // Base asset list (without dividers)
  const assets = useMemo(() => {
    if (propAssets) {return propAssets;}
    return folderFilesFiltered || [];
  }, [propAssets, folderFilesFiltered]);

  // Collapsed type groups are remembered per surface, so a group the user
  // folded away stays folded in the next folder and after a reload.
  const collapsedAssetGroups = useAssetGridStore(
    (state) => state.collapsedAssetGroups
  );
  const toggleAssetGroupCollapsed = useAssetGridStore(
    (state) => state.toggleAssetGroupCollapsed
  );
  const typeFilter = useAssetGridStore((state) => state.typeFilter);
  const setTypeFilter = useAssetGridStore((state) => state.setTypeFilter);
  const collapsedGroups = useMemo(
    () => new Set(collapsedAssetGroups),
    [collapsedAssetGroups]
  );

  const hasMultipleGroups = useMemo(() => {
    if (!hideSingleGroupHeader) {
      return true;
    }
    let firstGroup: string | null = null;
    for (const asset of assets) {
      const group = getAssetGroup(asset.content_type);
      if (firstGroup === null) {
        firstGroup = group;
      } else if (group !== firstGroup) {
        return true;
      }
    }
    return false;
  }, [assets, hideSingleGroupHeader]);

  // With one type filtered in (or one type group in compact drawer mode), a
  // single group header adds nothing (and collapsing it would hide every
  // asset), so the grid drops the headers.
  const preparedItems = useMemo(() => {
    return prepareItems(
      assets || [],
      collapsedGroups,
      typeFilter === "all" && hasMultipleGroups
    );
  }, [assets, collapsedGroups, typeFilter, hasMultipleGroups]);

  // Extract visual order of assets excluding dividers – this is the order that
  // users actually see and therefore the order that shift-range selection must
  // follow.
  const visualOrderAssets = useMemo(() => {
    return preparedItems.filter(isAssetItem);
  }, [preparedItems]);

  // Use the *visual* order for the selection algorithm so shift-click works
  // intuitively.  Ctrl-click behaviour is also more predictable because the
  // hook's internal maps match what the user sees.
  const { selectedAssetIds, handleSelectAsset } =
    useAssetSelection(visualOrderAssets);
  const openContextMenu = useContextMenuStore((state) => state.openContextMenu);
  const viewMode = useAssetGridStore((state) => state.viewMode);

  const theme = useTheme();
  const cssStyles = useMemo(() => styles(theme), [theme]);

  const [gridDimensions, setGridDimensions] = useState({
    columns: 1,
    itemWidth: 0,
    itemHeight: 0
  });
  const [containerSize, setContainerSize] = useState({ width: 0, height: 0 });
  const listScrollRef = useRef<HTMLDivElement>(null);

  const updateGridDimensions = useCallback(
    (width: number) => {
      if (width > 0) {
        const dimensions = calculateGridDimensions(
          width,
          assetItemSize,
          resolvedItemSpacing
        );
        setGridDimensions((prevDimensions) => {
          if (
            prevDimensions.columns !== dimensions.columns ||
            prevDimensions.itemWidth !== dimensions.itemWidth ||
            prevDimensions.itemHeight !== dimensions.itemHeight
          ) {
            return dimensions;
          }
          return prevDimensions;
        });
      }
    },
    [assetItemSize, resolvedItemSpacing]
  );

  const rowCount = useMemo(
    () => calculateRowCount(preparedItems, gridDimensions.columns),
    [preparedItems, gridDimensions.columns]
  );

  const onDragStart = useCallback(
    (assetId: string): string[] => [...selectedAssetIds, assetId],
    [selectedAssetIds]
  );

  const handleContextMenu = useCallback(
    (event: React.MouseEvent) => {
      event.preventDefault();
      event.stopPropagation();

      // Only show context menu if clicking on the grid content itself,
      // not on asset items or other elements
      const target = event.target as HTMLElement;
      const isGridContentArea =
        target.classList.contains("asset-grid-content") ||
        target.classList.contains("asset-list") ||
        target.classList.contains("autosizer-list");

      if (isGridContentArea) {
        openContextMenu(
          "asset-grid-context-menu",
          "",
          event.clientX,
          event.clientY
        );
      }
    },
    [openContextMenu]
  );

  const getRowHeight = useCallback(
    (index: number) => {
      const rowItems = getItemsForRow(
        preparedItems,
        index,
        gridDimensions.columns
      );
      if (rowItems[0]?.isDivider) {
        return DIVIDER_HEIGHT;
      }
      return gridDimensions.itemHeight + resolvedItemSpacing * 2;
    },
    [preparedItems, gridDimensions, resolvedItemSpacing]
  );

  // Separate stable data from selection state to prevent unnecessary re-renders
  const stableItemData = useMemo(() => {
    return {
      getItemsForRow: (index: number) =>
        getItemsForRow(preparedItems, index, gridDimensions.columns),
      gridDimensions,
      itemSpacing: resolvedItemSpacing,
      handleSelectAsset,
      onDragStart,
      onDoubleClick: onDoubleClick || (() => {}),
      collapsedGroups,
      toggleGroup: toggleAssetGroupCollapsed
    };
  }, [
    preparedItems,
    gridDimensions,
    resolvedItemSpacing,
    handleSelectAsset,
    onDragStart,
    onDoubleClick,
    collapsedGroups,
    toggleAssetGroupCollapsed
    // Note: selectedAssetIds is NOT included here!
  ]);

  const selectionData = useMemo(
    () => ({ selectedAssetIds }),
    [selectedAssetIds]
  );

  const itemData = useMemo(
    () => ({ ...stableItemData, ...selectionData }),
    [stableItemData, selectionData]
  );

  // A callback ref, not a mount effect: the loading and empty states render a
  // different root element than the grid. An observer set up once kept watching
  // the removed element, and the grid stayed at one column of zero-height tiles.
  const containerRef = useCallback((container: HTMLDivElement | null) => {
    if (!container) {
      return;
    }
    const resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        setContainerSize({
          width: entry.contentRect.width,
          height: entry.contentRect.height
        });
      }
    });
    resizeObserver.observe(container);
    return () => {
      resizeObserver.disconnect();
    };
  }, []);

  useEffect(() => {
    updateGridDimensions(containerSize.width);
  }, [containerSize, updateGridDimensions]);

  const virtualizer = useVirtualizer({
    count: rowCount,
    getScrollElement: () => listScrollRef.current,
    estimateSize: getRowHeight,
    overscan: theme.virtualScroll.overscan.gridRow,
  });

  const virtualizerRef = useRef(virtualizer);
  virtualizerRef.current = virtualizer;

  useEffect(() => {
    virtualizerRef.current.measure();
  }, [gridDimensions, assetItemSize, preparedItems]);

  // Later pages of a large library arrive behind the first one. Only the
  // panel's own listing pages; a caller's `assets` prop is complete.
  const loadingMoreFooter =
    isLoadingMore && !propAssets ? (
      <div className="loading-more">
        <LoadingSpinner size="small" text={t("states.loadingMore")} />
      </div>
    ) : null;

  // If list view is selected, render AssetListView instead
  if (viewMode === "list") {
    return (
      <div
        className="asset-grid-content"
        css={cssStyles}
        ref={containerRef}
        onContextMenu={handleContextMenu}
        style={{
          width: "100%",
          height: "100%",
          paddingLeft: isHorizontal ? getSpacingPx(SPACING.md) : "0"
        }}
      >
        <AssetListView
          assets={assets}
          onDoubleClick={onDoubleClick}
          containerWidth={containerSize.width}
          isHorizontal={isHorizontal}
        />
        {loadingMoreFooter}
      </div>
    );
  }

  // Default grid view. While the folder is loading (or failed to load), show
  // that instead of a misleading "empty folder" message. A filter that
  // matches nothing on the pages so far may still match on a later page.
  if (assets.length === 0) {
    return (
      <FlexColumn
        className="asset-grid-content"
        css={cssStyles}
        ref={containerRef}
        onContextMenu={handleContextMenu}
        align="center"
        justify="center"
        fullWidth
        fullHeight
      >
        {isLoading || (isLoadingMore && !propAssets) ? (
          <LoadingSpinner size="small" text={t("states.loading")} />
        ) : error ? (
          <EmptyState
            variant="error"
            title={t("states.loadError.title")}
            description={error.message || t("states.loadError.description")}
            actionText={t("actions.retry")}
            onAction={refetchAssets}
            size="small"
          />
        ) : typeFilter !== "all" ? (
          <EmptyState
            variant="no-results"
            title={t("states.filteredEmpty.title", {
              type: t(`types.${typeFilter}`, {
                defaultValue: assetTypeLabel(typeFilter)
              }).toLowerCase()
            })}
            description={t("states.filteredEmpty.description")}
            actionText={t("actions.showAllTypes")}
            onAction={() => setTypeFilter("all")}
            size="small"
          />
        ) : (
          <EmptyState
            variant="no-data"
            title={
              favoritesOnly
                ? t("states.empty.favorites.title")
                : t("states.empty.folder.title")
            }
            description={
              favoritesOnly
                ? t("states.empty.favorites.description")
                : t("states.empty.folder.description")
            }
            size="small"
          />
        )}
      </FlexColumn>
    );
  }

  return (
    <div
      className="asset-grid-content"
      css={cssStyles}
      ref={containerRef}
      onContextMenu={handleContextMenu}
      style={{
        width: "100%",
        height: "100%",
        paddingLeft: isHorizontal ? getSpacingPx(SPACING.md) : "0"
      }}
    >
      <div
        ref={listScrollRef}
        className="asset-list autosizer-list"
        style={{ overflow: "auto" }}
      >
        <div
          style={{
            height: virtualizer.getTotalSize(),
            width: "100%",
            position: "relative",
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
                transform: `translateY(${vi.start}px)`,
              }}
            >
              <AssetGridRow
                index={vi.index}
                style={ROW_STYLE}
                data={itemData}
              />
            </div>
          ))}
        </div>
      </div>
      {loadingMoreFooter}
    </div>
  );
});

AssetGridContent.displayName = 'AssetGridContent';

// Memoize component to prevent unnecessary re-renders
// AssetGridContent is used in contexts where parent updates frequently
// but the grid itself doesn't need to re-render
export default React.memo(AssetGridContent, (prevProps, nextProps) => {
  return (
    prevProps.itemSpacing === nextProps.itemSpacing &&
    prevProps.isHorizontal === nextProps.isHorizontal &&
    prevProps.assets === nextProps.assets &&
    prevProps.onDoubleClick === nextProps.onDoubleClick &&
    prevProps.hideSingleGroupHeader === nextProps.hideSingleGroupHeader
  );
});
