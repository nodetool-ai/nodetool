/** @jsxImportSource @emotion/react */
import React, { useCallback, useEffect, useMemo, useState, memo } from "react";
import { useTranslation } from "react-i18next";
import CloseIcon from "@mui/icons-material/CloseOutlined";
import GridViewIcon from "@mui/icons-material/GridView";
import MoreVertIcon from "@mui/icons-material/MoreVert";
import SelectAllIcon from "@mui/icons-material/SelectAll";
import StarBorderIcon from "@mui/icons-material/StarBorder";
import StarIcon from "@mui/icons-material/Star";
import TravelExploreIcon from "@mui/icons-material/TravelExplore";
import UnfoldLessIcon from "@mui/icons-material/UnfoldLess";
import UnfoldMoreIcon from "@mui/icons-material/UnfoldMore";
import ViewListIcon from "@mui/icons-material/ViewList";
import {
  Text,
  Tooltip,
  Divider,
  Box,
  AlertBanner,
  ContextMenu,
  EditorButton,
  FieldDensityContext,
  FlexColumn,
  FlexRow,
  MenuItemPrimitive,
  SearchInput,
  SPACING,
  SPACING_PX,
  UploadButton,
  getSpacingPx,
  ToolbarIconButton,
  ICON_SIZE
} from "../ui_primitives";
import { useColorScheme, useTheme } from "@mui/material/styles";
import useMediaQuery from "@mui/material/useMediaQuery";

import AudioPlayer from "../audio/AudioPlayer";
import AssetActionsMenu from "./AssetActionsMenu";
import AssetTypeFilterBar from "./AssetTypeFilterBar";
import OpenverseDialog from "./OpenverseDialog";
import AssetDeleteConfirmation from "./AssetDeleteConfirmation";
import AssetItemContextMenu from "../context_menus/AssetItemContextMenu";
import AssetGridContextMenu from "../context_menus/AssetGridContextMenu";
import ImageCompareDialog from "./ImageCompareDialog";
import AssetRenameConfirmation from "./AssetRenameConfirmation";
import TransformWithWorkflowDialog from "./TransformWithWorkflowDialog";
import AssetUploadOverlay from "./AssetUploadOverlay";
import AssetImportDialog from "./AssetImportDialog";
import Dropzone from "./Dropzone";
//  panels and styles
import AssetFilesPanel from "./panels/AssetFilesPanel";
import assetGridStyles from "./assetGridStyles";
import useClickOutsideDeselect from "./hooks/useClickOutsideDeselect";
import { useImportModeChoice } from "./hooks/useImportModeChoice";
import { useAssetGridShortcuts } from "../../hooks/assets/useAssetGridShortcuts";
import { useAssetProjectScope } from "../../hooks/assets/useAssetProjectScope";
import { useAssetSelection } from "../../hooks/assets/useAssetSelection";
import { ASSET_GROUP_KEYS } from "./assetGridUtils";

import { useAssetUpload } from "../../serverState/useAssetUpload";
import { useKeyPressedStore } from "../../stores/KeyPressedStore";
import { useSettingsStore } from "../../stores/SettingsStore";
import useAssets from "../../serverState/useAssets";
import { Asset } from "../../stores/ApiTypes";
import type { ImportMode } from "../../stores/AssetStore";
import AssetViewer from "./AssetViewer";
import { useAssetGridStore } from "../../stores/AssetGridStore";
import { useShallow } from "zustand/react/shallow";
import useContextMenuStore from "../../stores/ContextMenuStore";
import PanelErrorBoundary from "../common/PanelErrorBoundary";
import { formatFileSize } from "../../utils/formatUtils";
import { useOpenProjectConnection } from "../../lib/websocket/openProjectSignal";

const styles = assetGridStyles;

const COMPACT_SORT_OPTIONS: readonly {
  key: "date" | "name" | "size";
  labelKey: string;
}[] = [
  { key: "date", labelKey: "sortOptions.newestFirst" },
  { key: "name", labelKey: "sortOptions.nameAZ" },
  { key: "size", labelKey: "sortOptions.largestFirst" }
];

/**
 * Single compact control row for the Library drawer (Row 2 beneath PanelHeader):
 * Search input + inline Type selector + visible Upload button + overflow menu
 * (Favorites, Sort, View mode, Collapse/Expand groups, Openverse, Select all).
 */
const CompactLibraryToolbar: React.FC<{
  onUploadFiles?: (files: File[]) => void;
  visibleAssets?: Asset[];
}> = memo(({ onUploadFiles, visibleAssets }) => {
  const { t } = useTranslation("translation", {
    keyPrefix: "i18n-next42-assets-grid"
  });
  const { t: tActions } = useTranslation("translation", {
    keyPrefix: "i18n-next9"
  });
  const { t: tSort } = useTranslation(undefined, { keyPrefix: "i18n-next57" });
  const { folderFilesFiltered, typeCounts } = useAssets();

  const {
    assetSearchTerm,
    setAssetSearchTerm,
    favoritesOnly,
    setFavoritesOnly,
    typeFilter,
    viewMode,
    setViewMode,
    collapsedAssetGroups,
    setCollapsedAssetGroups,
    isGlobalSearchActive,
    isGlobalSearchMode,
    globalSearchResults
  } = useAssetGridStore(
    useShallow((state) => ({
      assetSearchTerm: state.assetSearchTerm,
      setAssetSearchTerm: state.setAssetSearchTerm,
      favoritesOnly: state.favoritesOnly,
      setFavoritesOnly: state.setFavoritesOnly,
      typeFilter: state.typeFilter,
      viewMode: state.viewMode,
      setViewMode: state.setViewMode,
      collapsedAssetGroups: state.collapsedAssetGroups,
      setCollapsedAssetGroups: state.setCollapsedAssetGroups,
      isGlobalSearchActive: state.isGlobalSearchActive,
      isGlobalSearchMode: state.isGlobalSearchMode,
      globalSearchResults: state.globalSearchResults
    }))
  );
  const selectableAssets = useMemo(
    () =>
      visibleAssets ??
      (isGlobalSearchMode && isGlobalSearchActive
        ? globalSearchResults
        : folderFilesFiltered),
    [
      visibleAssets,
      isGlobalSearchMode,
      isGlobalSearchActive,
      globalSearchResults,
      folderFilesFiltered
    ]
  );
  const { handleSelectAllAssets } = useAssetSelection(selectableAssets);
  const [assetsOrder, setAssetsOrder] = useSettingsStore(
    useShallow(
      (state) => [state.settings.assetsOrder, state.setAssetsOrder] as const
    )
  );

  const [overflowAnchor, setOverflowAnchor] = useState<HTMLElement | null>(
    null
  );
  const [openverseOpen, setOpenverseOpen] = useState(false);

  const visibleGroups = useMemo(
    () =>
      ASSET_GROUP_KEYS.filter(
        (key) => typeCounts[key] > 0 || key === typeFilter
      ),
    [typeCounts, typeFilter]
  );
  const anyExpanded = visibleGroups.some(
    (key) => !collapsedAssetGroups.includes(key)
  );

  const handleToggleCollapseAll = useCallback(() => {
    const others = collapsedAssetGroups.filter(
      (key) => !(visibleGroups as string[]).includes(key)
    );
    setCollapsedAssetGroups(
      anyExpanded ? [...others, ...visibleGroups] : others
    );
    setOverflowAnchor(null);
  }, [anyExpanded, collapsedAssetGroups, visibleGroups, setCollapsedAssetGroups]);

  const overflowOpen = Boolean(overflowAnchor);

  return (
    <>
      <FlexRow
        className="compact-library-toolbar"
        align="center"
        gap={SPACING.xs}
        sx={{
          pt: SPACING.sm,
          pb: SPACING.xs,
          flexShrink: 0,
          width: "100%",
          minWidth: 0
        }}
      >
        <Box sx={{ flex: "1 1 80px", minWidth: 0 }}>
          <FieldDensityContext.Provider value="compact">
            <SearchInput
              value={assetSearchTerm ?? ""}
              onChange={setAssetSearchTerm}
              debounceMs={200}
              placeholder={t("search.compactPlaceholder", {
                defaultValue: "Search"
              })}
              ariaLabel={t("search.allAssets")}
              fullWidth
            />
          </FieldDensityContext.Provider>
        </Box>
        <AssetTypeFilterBar compactDrawer />
        <UploadButton
          onFileSelect={(files) => onUploadFiles?.(files)}
          iconVariant="file"
          tooltip={tActions("assets.uploadFilesTooltip")}
          multiple
        />
        <ToolbarIconButton
          icon={<MoreVertIcon />}
          tooltip={t("actions.moreOptions", {
            defaultValue: "More library options"
          })}
          ariaLabel={t("actions.moreOptions", {
            defaultValue: "More library options"
          })}
          aria-haspopup="menu"
          aria-expanded={overflowOpen}
          active={overflowOpen || favoritesOnly}
          onClick={(event) => setOverflowAnchor(event.currentTarget)}
          tooltipPlacement="bottom"
          nodrag={false}
        />
      </FlexRow>

      <ContextMenu
        open={overflowOpen}
        anchorEl={overflowAnchor}
        onClose={() => setOverflowAnchor(null)}
        anchorOrigin={{ vertical: "bottom", horizontal: "right" }}
        transformOrigin={{ vertical: "top", horizontal: "right" }}
      >
        <MenuItemPrimitive
          checkable="checkbox"
          checked={favoritesOnly}
          icon={favoritesOnly ? <StarIcon /> : <StarBorderIcon />}
          label={tActions("assets.favorites")}
          onClick={() => {
            setFavoritesOnly(!favoritesOnly);
            setOverflowAnchor(null);
          }}
        />
        <Divider />
        {COMPACT_SORT_OPTIONS.map((option) => (
          <MenuItemPrimitive
            key={option.key}
            checkable="radio"
            checked={assetsOrder === option.key}
            label={tSort(option.labelKey)}
            onClick={() => {
              setAssetsOrder(option.key);
              setOverflowAnchor(null);
            }}
          />
        ))}
        <Divider />
        <MenuItemPrimitive
          checkable="radio"
          checked={viewMode === "grid"}
          icon={<GridViewIcon fontSize="small" />}
          label={tSort("viewOptions.grid")}
          onClick={() => {
            setViewMode("grid");
            setOverflowAnchor(null);
          }}
        />
        <MenuItemPrimitive
          checkable="radio"
          checked={viewMode === "list"}
          icon={<ViewListIcon fontSize="small" />}
          label={tSort("viewOptions.list")}
          onClick={() => {
            setViewMode("list");
            setOverflowAnchor(null);
          }}
        />
        {typeFilter === "all" && visibleGroups.length > 1 && <Divider />}
        {typeFilter === "all" && visibleGroups.length > 1 && (
          <MenuItemPrimitive
            icon={anyExpanded ? <UnfoldLessIcon /> : <UnfoldMoreIcon />}
            label={
              anyExpanded
                ? t("filters.collapseAll")
                : t("filters.expandAll")
            }
            onClick={handleToggleCollapseAll}
          />
        )}
        <Divider />
        <MenuItemPrimitive
          icon={<TravelExploreIcon />}
          label={tActions("assets.openverse")}
          onClick={() => {
            setOverflowAnchor(null);
            setOpenverseOpen(true);
          }}
        />
        <MenuItemPrimitive
          icon={<SelectAllIcon />}
          label={tSort("actions.selectAll")}
          onClick={() => {
            handleSelectAllAssets();
            setOverflowAnchor(null);
          }}
        />
      </ContextMenu>

      {openverseOpen && (
        <OpenverseDialog open onClose={() => setOpenverseOpen(false)} />
      )}
    </>
  );
});
CompactLibraryToolbar.displayName = "CompactLibraryToolbar";

/** Displays count and total size of selected assets, with a clear button */
const SelectedItemsInfo: React.FC<{
  selectedAssetIds: string[];
  assets: Asset[];
  onClear: () => void;
}> = memo(({ selectedAssetIds, assets, onClear }) => {
  const { t } = useTranslation("translation", {
    keyPrefix: "i18n-next42-assets-grid"
  });
  const totalSize = useMemo(() => {
    if (selectedAssetIds.length === 0) return 0;
    const selectedSet = new Set(selectedAssetIds);
    return assets.reduce((sum, asset) => {
      if (selectedSet.has(asset.id)) {
        return sum + (asset.size ?? 0);
      }
      return sum;
    }, 0);
  }, [selectedAssetIds, assets]);

  // The row keeps its height while nothing is selected: selecting an asset
  // as a drag starts must not push the grid under the pointer.
  const hidden = selectedAssetIds.length === 0;

  return (
    <div
      className="header-info"
      aria-hidden={hidden}
      style={hidden ? { visibility: "hidden" } : undefined}
    >
      <div className="selected-asset-info">
        <Text className="selected-info">
          {t("selection.selected", { count: selectedAssetIds.length })}
          {totalSize > 0 && (
            <Tooltip title={t("selection.totalSize")} disableInteractive>
              <span style={{ marginLeft: getSpacingPx(SPACING.md), opacity: 0.7 }}>
                ({formatFileSize(totalSize)})
              </span>
            </Tooltip>
          )}
        </Text>
        <ToolbarIconButton
          className="clear-selection"
          icon={<CloseIcon />}
          tooltip={t("actions.clearSelection")}
          shortcut={["Esc"]}
          tooltipPlacement="top"
          onClick={onClear}
          size="small"
          sx={{ ml: SPACING.micro, "& .MuiSvgIcon-root": { fontSize: ICON_SIZE.xs } }}
        />
      </div>
    </div>
  );
});
SelectedItemsInfo.displayName = "SelectedItemsInfo";

interface AssetGridProps {
  maxItemSize?: number;
  itemSpacing?: number;
  isHorizontal?: boolean;
  sortedAssets?: Asset[];
  isFullscreenAssets?: boolean;
  isMobile?: boolean;
  /**
   * Compact drawer mode: hides the inner project dropdown (when an outer
   * scope toggle owns project scope), folds Collapse all into the toolbar,
   * keeps type chips to one scrollable row, and removes inner chrome padding.
   */
  compactDrawer?: boolean;
}

const AssetGrid: React.FC<AssetGridProps> = ({
  maxItemSize = 100,
  itemSpacing = SPACING_PX.xs,
  isHorizontal,
  sortedAssets,
  isFullscreenAssets,
  isMobile = false,
  compactDrawer = false
}) => {
  const { t } = useTranslation("translation", {
    keyPrefix: "i18n-next42-assets-grid"
  });
  // Opens the socket, so the folder is watched and the grid hears of renames.
  useOpenProjectConnection();
  const {
    error,
    folderFilesFiltered,
    projectId,
    refetchAssets
  } = useAssets();
  const { scopeKey } = useAssetProjectScope();
  const {
    setOpenAsset,
    setSelectedAssetIds,
    setRenameDialogOpen,
    openAsset,
    selectedAssetIds,
    currentAudioAsset,
    isGlobalSearchActive,
    isGlobalSearchMode,
    globalSearchResults,
    gridScopeProjectId
  } = useAssetGridStore(
    useShallow((state) => ({
      setOpenAsset: state.setOpenAsset,
      setSelectedAssetIds: state.setSelectedAssetIds,
      setRenameDialogOpen: state.setRenameDialogOpen,
      openAsset: state.openAsset,
      selectedAssetIds: state.selectedAssetIds,
      currentAudioAsset: state.currentAudioAsset,
      isGlobalSearchActive: state.isGlobalSearchActive,
      isGlobalSearchMode: state.isGlobalSearchMode,
      globalSearchResults: state.globalSearchResults,
      gridScopeProjectId: state.scopeProjectId
    }))
  );
  const openMenuType = useContextMenuStore((state) => state.openMenuType);

  const theme = useTheme();
  const { mode, systemMode } = useColorScheme();
  const activeColorMode =
    mode === "system" ? (systemMode ?? "dark") : (mode ?? "dark");
  const activeSchemePalette = theme.colorSchemes?.[activeColorMode]?.palette;

  // The fullscreen page shows the wide single-row toolbar. On a narrow
  // viewport fall back to the compact toolbar.
  const isNarrow = useMediaQuery(theme.breakpoints.down("sm"));
  const isFullscreenWide = Boolean(isFullscreenAssets) && !isNarrow;

  // Separate selectors prevent unnecessary re-renders when only one key state changes
  const F2KeyPressed = useKeyPressedStore((state) => state.isKeyPressed("F2"));
  const spaceKeyPressed = useKeyPressedStore((state) => state.isKeyPressed(" "));

  const { uploadAsset, isUploading } = useAssetUpload();

  const deselectIgnoreClasses = useMemo(
    () => [
      "content-type-header",
      "selected-info",
      "infinite-scroll-component",
      "current-folder",
      "asset-info",
      "asset-grid-container",
      "asset-list",
      "autosizer-list",
      "asset-grid-row",
      "asset-grid-content",
      "asset-menu",
      "panel-right",
      "dropzone",
      "asset-menu-item"
    ],
    []
  );

  useClickOutsideDeselect(
    deselectIgnoreClasses,
    selectedAssetIds.length > 0,
    () => setSelectedAssetIds([])
  );

  useEffect(() => {
    if (F2KeyPressed && selectedAssetIds.length > 0) {
      setRenameDialogOpen(true);
    }
  }, [F2KeyPressed, selectedAssetIds, setRenameDialogOpen]);

  // File-manager shortcuts (select-all, delete, deselect, open) on the
  // fullscreen page, where there's no workflow canvas to collide with. The
  // list mirrors what the grid displays so Cmd+A and toolbar Select All
  // target the visible assets (including active global search results).
  const isGlobalSearchInScope =
    isGlobalSearchMode &&
    isGlobalSearchActive &&
    (gridScopeProjectId === null || gridScopeProjectId === scopeKey);
  const visibleAssets = useMemo(
    () =>
      isGlobalSearchInScope
        ? globalSearchResults
        : (sortedAssets ?? folderFilesFiltered ?? []),
    [isGlobalSearchInScope, globalSearchResults, sortedAssets, folderFilesFiltered]
  );
  useAssetGridShortcuts(visibleAssets, Boolean(isFullscreenAssets));

  const startUploads = useCallback(
    (files: File[], importMode?: ImportMode) => {
      files.forEach((file: File) => {
        const upload: Parameters<typeof uploadAsset>[0] = {
          file: file,
          project_id: projectId
        };
        if (importMode) {
          upload.importMode = importMode;
        }
        uploadAsset(upload);
      });
    },
    [projectId, uploadAsset]
  );
  const importChoice = useImportModeChoice(startUploads);
  const uploadFiles = importChoice.importFiles;

  const filesPanel = (
    <PanelErrorBoundary panelName="Assets">
      <AssetFilesPanel
        assets={sortedAssets}
        isHorizontal={isHorizontal}
        itemSpacing={itemSpacing}
        compactDrawer={compactDrawer}
      />
    </PanelErrorBoundary>
  );

  // Stale/cached assets may still render while a refresh fails. Empty-folder
  // failures are handled inside AssetGridContent's EmptyState instead.
  const showInlineFetchError =
    error != null && (folderFilesFiltered?.length ?? 0) > 0;

  return (
    <Box
      css={styles(theme)}
      className={`asset-grid-container${compactDrawer ? " asset-grid-compact-drawer" : ""}`}
    >
      {openAsset && (
        <AssetViewer
          asset={openAsset}
          sortedAssets={visibleAssets}
          open={openAsset !== null}
          onClose={() => setOpenAsset(null)}
        />
      )}
      {compactDrawer ? (
        <CompactLibraryToolbar
          onUploadFiles={uploadFiles}
          visibleAssets={visibleAssets}
        />
      ) : (
        !isMobile && (
          <AssetActionsMenu
            maxItemSize={maxItemSize}
            onUploadFiles={uploadFiles}
            isFullscreenAssets={isFullscreenWide}
            hideProjectFilter={false}
            showCollapseAll={false}
            visibleAssets={visibleAssets}
          />
        )
      )}
      {showInlineFetchError && (
        <AlertBanner
          className="asset-grid-fetch-error"
          severity="error"
          compact
          title={t("states.refreshError.title")}
          sx={{
            flexShrink: 0,
            mb: getSpacingPx(SPACING.sm),
            mx: isMobile ? getSpacingPx(SPACING.md) : 0
          }}
          action={
            <EditorButton
              color="inherit"
              size="small"
              onClick={() => refetchAssets()}
            >
              {t("actions.retry")}
            </EditorButton>
          }
        >
          {error.message}
        </AlertBanner>
      )}
      {!isMobile && (!compactDrawer || selectedAssetIds.length > 0) && (
        <SelectedItemsInfo
          selectedAssetIds={selectedAssetIds}
          assets={visibleAssets}
          onClear={() => setSelectedAssetIds([])}
        />
      )}
      {/* Drag-and-drop enabled region; upload button now in toolbar */}
      <Dropzone onDrop={uploadFiles}>
        <FlexColumn
          className="asset-dropzone-fill"
          sx={{
            height: "100%",
            minHeight: 0,
            overflow: "hidden",
            flex: 1
          }}
        >
          {filesPanel}
        </FlexColumn>
      </Dropzone>
      {!compactDrawer && <Divider />}
      {currentAudioAsset && (
        <AudioPlayer
          fontSize="small"
          alwaysShowControls={true}
          source={currentAudioAsset?.get_url || ""}
          filename={currentAudioAsset?.name}
          height={30}
          waveformHeight={30}
          barHeight={0.8}
          minimapHeight={20}
          minimapBarHeight={1.0}
          waveColor={activeSchemePalette?.grey[400]}
          progressColor={activeSchemePalette?.primary.main}
          minPxPerSec={1}
          playOnLoad={spaceKeyPressed}
        />
      )}
      {openMenuType === "asset-item-context-menu" && <AssetItemContextMenu />}
      {openMenuType === "asset-grid-context-menu" && <AssetGridContextMenu />}
      <AssetDeleteConfirmation assets={selectedAssetIds} />
      <AssetRenameConfirmation assets={selectedAssetIds} />
      <ImageCompareDialog />
      <TransformWithWorkflowDialog />
      <AssetImportDialog
        request={importChoice.request}
        onImport={importChoice.choose}
        onCancel={importChoice.cancel}
      />
      {isUploading && <AssetUploadOverlay />}
    </Box>
  );
};

export default memo(AssetGrid);
