/** @jsxImportSource @emotion/react */
import React, { useCallback, useRef, memo } from "react";
import SearchErrorBoundary from "../../SearchErrorBoundary";
import GlobalSearchResults from "../GlobalSearchResults";
import AssetGridContent from "../AssetGridContent";
import AssetTypeFilterBar from "../AssetTypeFilterBar";
import { useAssetGridStore } from "../../../stores/AssetGridStore";
import { Asset, AssetWithPath } from "../../../stores/ApiTypes";
import { useWorkspaceTabsStore } from "../../../stores/WorkspaceTabsStore";
import { useAssetProjectScope } from "../../../hooks/assets/useAssetProjectScope";
import { FlexColumn } from "../../ui_primitives";
import { useTheme } from "@mui/material/styles";

interface AssetFilesPanelProps {
  assets?: Asset[];
  isHorizontal?: boolean;
  itemSpacing?: number;
  compactDrawer?: boolean;
}
const AssetFilesPanel: React.FC<AssetFilesPanelProps> = ({
  assets,
  isHorizontal,
  itemSpacing,
  compactDrawer = false
}) => {
  const containerRef = useRef<HTMLDivElement>(null);

  const setOpenAssetLocal = useAssetGridStore((state) => state.setOpenAsset);
  const isGlobalSearchActiveLocal = useAssetGridStore(
    (state) => state.isGlobalSearchActive
  );
  const isGlobalSearchModeLocal = useAssetGridStore(
    (state) => state.isGlobalSearchMode
  );
  const globalSearchResultsLocal = useAssetGridStore(
    (state) => state.globalSearchResults
  );
  const setIsGlobalSearchActiveLocal = useAssetGridStore(
    (state) => state.setIsGlobalSearchActive
  );
  const setIsGlobalSearchModeLocal = useAssetGridStore(
    (state) => state.setIsGlobalSearchMode
  );
  const resetForProject = useAssetGridStore((state) => state.resetForProject);
  const setProjectFilter = useAssetGridStore(
    (state) => state.setProjectFilter
  );
  const gridScopeProjectId = useAssetGridStore(
    (state) => state.scopeProjectId
  );
  const { projectId: scopeProjectId, scopeKey } = useAssetProjectScope();
  const setActiveProjectId = useWorkspaceTabsStore(
    (state) => state.setActiveProjectId
  );
  const showGlobalSearchResults =
    isGlobalSearchModeLocal &&
    isGlobalSearchActiveLocal &&
    (gridScopeProjectId === null || gridScopeProjectId === scopeKey);

  const handleDoubleClick = useCallback(
    (asset: Asset) => {
      setOpenAssetLocal(asset);
    },
    [setOpenAssetLocal]
  );

  const handleGlobalSearchAssetDoubleClick = useCallback(
    (asset: AssetWithPath) => {
      setOpenAssetLocal(asset);
    },
    [setOpenAssetLocal]
  );

  const handleNavigateToFolder = useCallback(
    (_folderId: string, _folderPath: string, projectId?: string) => {
      // The library is flat: show the result's project. Across every project
      // it is already in scope.
      if (scopeProjectId && projectId && projectId !== scopeProjectId) {
        resetForProject(projectId);
        setProjectFilter(null);
        setActiveProjectId(projectId);
      }
      setIsGlobalSearchActiveLocal(false);
      setIsGlobalSearchModeLocal(false);
    },
    [
      scopeProjectId,
      resetForProject,
      setActiveProjectId,
      setProjectFilter,
      setIsGlobalSearchActiveLocal,
      setIsGlobalSearchModeLocal
    ]
  );

  const theme = useTheme();

  return (
    <FlexColumn
      fullHeight
      sx={{
        minHeight: 0,
        overflow: "hidden",
        backgroundColor: compactDrawer
          ? "transparent"
          : theme.vars.palette.c_editor_bg_color
      }}
    >
      <FlexColumn
        className={`asset-content-wrapper ${
          showGlobalSearchResults
            ? "global-search-mode"
            : "normal-grid-mode"
        }`}
        sx={{
          flex: 1,
          minHeight: 0,
          overflow: "hidden"
        }}
        ref={containerRef}
      >
        {showGlobalSearchResults ? (
          <SearchErrorBoundary fallbackTitle="Search results error">
            <GlobalSearchResults
              results={globalSearchResultsLocal}
              onAssetDoubleClick={handleGlobalSearchAssetDoubleClick}
              onNavigateToFolder={handleNavigateToFolder}
              containerWidth={containerRef.current?.offsetWidth || 800}
            />
          </SearchErrorBoundary>
        ) : (
          <>
            {!compactDrawer && (
              <AssetTypeFilterBar compactDrawer={compactDrawer} />
            )}
            <AssetGridContent
              assets={assets}
              isHorizontal={isHorizontal}
              itemSpacing={itemSpacing}
              onDoubleClick={handleDoubleClick}
              hideSingleGroupHeader={compactDrawer}
            />
          </>
        )}
      </FlexColumn>
    </FlexColumn>
  );
};

AssetFilesPanel.displayName = "AssetFilesPanel";

export default memo(AssetFilesPanel);
