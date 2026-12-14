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
import { useTheme } from "@mui/material/styles";

interface AssetFilesPanelProps {
  isHorizontal?: boolean;
  itemSpacing?: number;
  compactDrawer?: boolean;
}
const AssetFilesPanel: React.FC<AssetFilesPanelProps> = ({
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
  const { projectId: scopeProjectId } = useAssetProjectScope();
  const setActiveProjectId = useWorkspaceTabsStore(
    (state) => state.setActiveProjectId
  );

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
    <div
      style={{
        height: "100%",
        minHeight: 0,
        overflow: "hidden",
        display: "flex",
        flexDirection: "column",
        backgroundColor: compactDrawer
          ? "transparent"
          : theme.vars.palette.c_editor_bg_color
      }}
    >
      <div
        className={`asset-content-wrapper ${
          isGlobalSearchModeLocal && isGlobalSearchActiveLocal
            ? "global-search-mode"
            : "normal-grid-mode"
        }`}
        style={{
          flex: 1,
          minHeight: 0,
          display: "flex",
          flexDirection: "column",
          overflow: "hidden"
        }}
        ref={containerRef}
      >
        {isGlobalSearchModeLocal && isGlobalSearchActiveLocal ? (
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
              isHorizontal={isHorizontal}
              itemSpacing={itemSpacing}
              onDoubleClick={handleDoubleClick}
              hideSingleGroupHeader={compactDrawer}
            />
          </>
        )}
      </div>
    </div>
  );
};

AssetFilesPanel.displayName = "AssetFilesPanel";

export default memo(AssetFilesPanel);
