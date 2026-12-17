/** @jsxImportSource @emotion/react */
import { css } from "@emotion/react";
import React, { useCallback, memo, useMemo, useRef, useEffect } from "react";
import { useTranslation } from "react-i18next";
import {
  EditorButton,
  FlexRow,
  Text,
  Tooltip,
  Box,
  MOTION,
  BORDER_RADIUS,
  getSpacingPx,
  SPACING,
  EmptyState,
  LoadingSpinner
} from "../ui_primitives";
import FolderIcon from "@mui/icons-material/FolderOutlined";
import NavigateIcon from "@mui/icons-material/NavigateNext";
import { AssetWithPath } from "../../stores/ApiTypes";
import { useAssetSelection } from "../../hooks/assets/useAssetSelection";
import useContextMenuStore from "../../stores/ContextMenuStore";
import { formatFileSize } from "../../utils/formatUtils";
import { secondsToHMS } from "../../utils/formatDateAndTime";
import { IconForType } from "../../config/IconForType";
import { getAssetCategory } from "./assetGridUtils";
import { useAssetGridStore } from "../../stores/AssetGridStore";
import {
  GLOBAL_SEARCH_PAGE_SIZE,
  useAssetSearch
} from "../../serverState/useAssetSearch";
import { useTheme } from "@mui/material/styles";
import type { Theme } from "@mui/material/styles";
import {
  serializeDragData,
  createAssetDragImage
} from "../../lib/dragdrop";
import { useDragDropStore } from "../../lib/dragdrop/store";
import { useImageThumbnail } from "../../hooks/useImageThumbnail";

interface GlobalSearchResultsProps {
  results: AssetWithPath[];
  onAssetDoubleClick?: (asset: AssetWithPath) => void;
  onNavigateToFolder?: (
    folderId: string,
    folderPath: string,
    projectId?: string
  ) => void;
  containerWidth?: number;
}

const styles = (theme: Theme) =>
  css({
    "&": {
      width: "100%",
      height: "100%"
    },
    ".search-results-container": {
      display: "flex",
      flexDirection: "column",
      height: "calc(100% - 120px)",
      paddingBottom: getSpacingPx(SPACING.xl)
    },
    ".search-results-header": {
      display: "flex",
      alignItems: "center",
      justifyContent: "space-between",
      padding: `${getSpacingPx(SPACING.xxl)} ${getSpacingPx(SPACING.xl)} ${getSpacingPx(SPACING.xl)}`,
      backgroundColor: theme.vars.palette.background.paper
    },
    ".search-results-title": {
      fontSize: theme.fontSizeNormal,
      fontFamily: theme.fontFamily2,
      textTransform: "uppercase",
      color: theme.vars.palette.grey[100],
      fontWeight: 500
    },
    ".search-results-count": {
      fontSize: theme.fontSizeSmall,
      color: theme.vars.palette.grey[200]
    },
    ".search-results-content": {
      flex: 1,
      overflow: "auto",
      paddingBottom: "4em"
    },
    ".search-result-item": {
      display: "flex",
      alignItems: "center",
      padding: `${getSpacingPx(SPACING.lg)} ${getSpacingPx(SPACING.xl)}`,
      borderBottom: `1px solid ${theme.vars.palette.divider}`,
      cursor: "grab",
      transition: MOTION.background,
      "&:hover": {
        backgroundColor: theme.vars.palette.action.hover
      },
      "&.selected": {
        backgroundColor: `${theme.vars.palette.primary.main}22`,
        borderLeft: `3px solid ${"var(--palette-primary-main)"}`
      },
      "&:active": {
        cursor: "grabbing"
      }
    },
    ".result-item-icon": {
      marginRight: getSpacingPx(SPACING.lg),
      width: "32px",
      height: "32px",
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      flexShrink: 0,
      "& .icon-container": {
        transform: "scale(0.85)",
        opacity: 0.8
      }
    },
    ".result-item-thumbnail": {
      marginRight: getSpacingPx(SPACING.lg),
      width: "40px",
      height: "40px",
      borderRadius: BORDER_RADIUS.sm,
      backgroundSize: "cover",
      backgroundPosition: "center",
      backgroundRepeat: "no-repeat",
      backgroundColor: theme.vars.palette.background.paper,
      border: `1px solid ${theme.vars.palette.grey[600]}`,
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      overflow: "hidden",
      flexShrink: 0,
      position: "relative",
      "&::after": {
        content: '""',
        position: "absolute",
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        border: `1px solid ${theme.vars.palette.grey[500]}22`,
        borderRadius: BORDER_RADIUS.sm,
        pointerEvents: "none"
      }
    },
    ".result-item-content": {
      flex: 1,
      minWidth: 0,
      display: "flex",
      flexDirection: "column",
      gap: 0
    },
    ".result-item-name": {
      fontSize: theme.fontSizeNormal,
      color: theme.vars.palette.grey[0],
      fontWeight: 500,
      overflow: "hidden",
      textOverflow: "ellipsis",
      whiteSpace: "nowrap",
      userSelect: "none"
    },
    ".result-item-match": {
      fontSize: theme.fontSizeSmaller,
      color: theme.vars.palette.grey[200],
      overflow: "hidden",
      textOverflow: "ellipsis",
      whiteSpace: "nowrap"
    },
    ".result-item-details": {
      display: "flex",
      alignItems: "center",
      gap: getSpacingPx(SPACING.lg),
      fontSize: theme.fontSizeSmaller,
      color: theme.vars.palette.grey[400],
      userSelect: "none"
    },
    ".result-item-location": {
      display: "flex",
      alignItems: "center",
      gap: getSpacingPx(SPACING.md)
    },
    ".folder-breadcrumb": {
      display: "flex",
      alignItems: "center",
      gap: getSpacingPx(SPACING.xs),
      fontSize: theme.fontSizeSmaller,
      color: theme.vars.palette.grey[200],
      userSelect: "none"
    },
    ".folder-navigate-btn": {
      minWidth: "auto",
      padding: `${getSpacingPx(SPACING.xs)} ${getSpacingPx(SPACING.md)}`,
      fontSize: theme.fontSizeSmaller,
      textTransform: "none",
      color: "var(--palette-primary-main)",
      "&:hover": {
        backgroundColor: "var(--palette-primary-main)" + "22"
      }
    },
    ".result-duration": {
      fontFamily: theme.fontFamily2,
      color: theme.vars.palette.grey[200]
    },
    ".empty-results": {
      display: "flex",
      flexDirection: "column",
      alignItems: "center",
      justifyContent: "center",
      height: "200px",
      color: theme.vars.palette.grey[400],
      fontSize: theme.fontSizeNormal
    }
  });

/**
 * A result row's preview. Rows are a few dozen pixels wide, so they paint the
 * 512px thumbnail: the full image only while a fresh upload's thumbnail is
 * still being written, and never a video file, which no browser paints as a
 * background image.
 */
const SearchResultThumbnail: React.FC<{
  asset: AssetWithPath;
  title: string;
}> = ({ asset, title }) => {
  const isVideo = asset.content_type?.startsWith("video/") ?? false;
  const imageUrl = useImageThumbnail(
    isVideo ? null : asset.thumb_url,
    isVideo ? null : asset.get_url
  );
  const url = isVideo ? asset.thumb_url : imageUrl;
  return (
    <div
      className="global-search-result-thumbnail result-item-thumbnail"
      style={url ? { backgroundImage: `url(${url})` } : undefined}
      title={title}
      data-testid="global-search-result-thumbnail"
    />
  );
};

const GlobalSearchResults: React.FC<GlobalSearchResultsProps> = ({
  results,
  onAssetDoubleClick,
  onNavigateToFolder,
  containerWidth = 1200
}) => {
  const theme = useTheme();
  const { t } = useTranslation();
  const rootStyles = useMemo(() => styles(theme), [theme]);
  const { selectedAssetIds, handleSelectAsset } = useAssetSelection(results);
  const openContextMenu = useContextMenuStore((state) => state.openContextMenu);
  const globalSearchQuery = useAssetGridStore(
    (state) => state.globalSearchQuery
  );
  const setSelectedAssetIds = useAssetGridStore(
    (state) => state.setSelectedAssetIds
  );
  const setSelectedAssets = useAssetGridStore(
    (state) => state.setSelectedAssets
  );
  const selectedAssets = useAssetGridStore(
    (state) => state.selectedAssets
  );
  const setGlobalSearchResults = useAssetGridStore(
    (state) => state.setGlobalSearchResults
  );
  const {
    searchAssets,
    isSearching: isLocalSearching,
    scopeKey,
    pagination,
    setGlobalSearchPagination,
    setGlobalSearchLoadingMore
  } = useAssetSearch();
  const hasMatchingPagination =
    pagination !== undefined &&
    pagination.query === globalSearchQuery &&
    pagination.scopeKey === scopeKey;
  const isSearching = isLocalSearching || Boolean(pagination?.isSearching);
  const nextCursor = hasMatchingPagination ? pagination.nextCursor : null;
  const serverTotalCount =
    hasMatchingPagination && pagination.totalCount !== null
      ? Math.max(pagination.totalCount, results.length)
      : null;
  const isLoadingMore = hasMatchingPagination ? pagination.isLoadingMore : false;
  const hasMore = Boolean(nextCursor);
  const loadMoreAbortRef = useRef<AbortController | null>(null);
  // The result list is not virtualized, so the per-result selection test below
  // runs over every hit.
  const selectedAssetIdSet = useMemo(
    () => new Set(selectedAssetIds),
    [selectedAssetIds]
  );
  const setActiveDrag = useDragDropStore((s) => s.setActiveDrag);
  const clearDrag = useDragDropStore((s) => s.clearDrag);

  const dragImageTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (dragImageTimeoutRef.current) {
        clearTimeout(dragImageTimeoutRef.current);
      }
      if (loadMoreAbortRef.current) {
        loadMoreAbortRef.current.abort();
      }
    };
  }, []);

  useEffect(() => {
    if (loadMoreAbortRef.current) {
      loadMoreAbortRef.current.abort();
      loadMoreAbortRef.current = null;
    }
  }, [globalSearchQuery, scopeKey]);

  const handleLoadMore = useCallback(async () => {
    if (!nextCursor || isLoadingMore || !globalSearchQuery.trim()) {
      return;
    }
    if (loadMoreAbortRef.current) {
      loadMoreAbortRef.current.abort();
    }
    const controller = new AbortController();
    loadMoreAbortRef.current = controller;
    setGlobalSearchLoadingMore?.(true);
    try {
      const page = await searchAssets(
        globalSearchQuery,
        undefined,
        GLOBAL_SEARCH_PAGE_SIZE,
        nextCursor,
        controller.signal
      );
      if (controller.signal.aborted || !page) {
        return;
      }
      const seen = new Set(results.map((item) => item.id));
      const appended = page.assets.filter((item) => {
        if (seen.has(item.id)) {
          return false;
        }
        seen.add(item.id);
        return true;
      });
      const merged = appended.length > 0 ? [...results, ...appended] : results;
      setGlobalSearchResults?.(merged);
      const next =
        page.next_cursor && page.next_cursor !== nextCursor
          ? page.next_cursor
          : null;
      setGlobalSearchPagination?.({
        query: globalSearchQuery,
        nextCursor: next,
        totalCount:
          typeof page.total_count === "number"
            ? page.total_count
            : serverTotalCount
      });
    } finally {
      if (loadMoreAbortRef.current === controller) {
        loadMoreAbortRef.current = null;
        setGlobalSearchLoadingMore?.(false);
      }
    }
  }, [
    globalSearchQuery,
    isLoadingMore,
    nextCursor,
    results,
    searchAssets,
    serverTotalCount,
    setGlobalSearchLoadingMore,
    setGlobalSearchPagination,
    setGlobalSearchResults
  ]);

  const handleResultsScroll = useCallback(
    (event: React.UIEvent<HTMLDivElement>) => {
      if (!hasMore || isLoadingMore) {
        return;
      }
      const target = event.currentTarget;
      if (target.scrollHeight - target.scrollTop - target.clientHeight < 200) {
        void handleLoadMore();
      }
    },
    [handleLoadMore, hasMore, isLoadingMore]
  );


  const handleContextMenu = useCallback(
    (event: React.MouseEvent, assetId?: string) => {
      event.preventDefault();
      event.stopPropagation();

      if (assetId) {
        // If right-clicking on a non-selected item, select only that item first
        if (!selectedAssetIds.includes(assetId)) {
          setSelectedAssetIds([assetId]);
          const clicked = results.find((a) => a.id === assetId);
          setSelectedAssets(clicked ? [clicked] : []);
        }
        openContextMenu(
          "asset-item-context-menu",
          assetId,
          event.clientX,
          event.clientY
        );
      }
    },
    [
      openContextMenu,
      selectedAssetIds,
      setSelectedAssetIds,
      setSelectedAssets,
      results
    ]
  );

  const handleDragStart = useCallback(
    (e: React.DragEvent, asset: AssetWithPath) => {
      let assetIds;

      if (selectedAssetIds && selectedAssetIds.includes(asset.id)) {
        assetIds = selectedAssetIds;
      } else {
        assetIds = [asset.id];
        handleSelectAsset(asset.id);
      }

      if (assetIds.length === 1) {
        serializeDragData(
          {
            type: "asset",
            payload: asset,
            metadata: { sourceId: asset.id }
          },
          e.dataTransfer
        );
      } else {
        const assetsById = new Map(
          [...results, ...(selectedAssets || []), asset].map((a) => [a.id, a])
        );
        const resolvedAssets = assetIds
          .map((id) => assetsById.get(id))
          .filter((a): a is AssetWithPath => a !== undefined);
        serializeDragData(
          {
            type: "assets-multiple",
            payload: assetIds,
            metadata: {
              count: assetIds.length,
              sourceId: asset.id,
              assets: resolvedAssets
            }
          },
          e.dataTransfer
        );
      }

      // Also set legacy single asset key for components that only check "asset"
      // Note: serializeDragData sets "selectedAssetIds" but some code may only check "asset"
      e.dataTransfer.setData("asset", JSON.stringify(asset));

      const dragImage = createAssetDragImage(asset, assetIds.length, selectedAssets || []);
      document.body.appendChild(dragImage);
      e.dataTransfer.setDragImage(dragImage, 10, 10);

      if (dragImageTimeoutRef.current) {
        clearTimeout(dragImageTimeoutRef.current);
      }

      dragImageTimeoutRef.current = setTimeout(() => {
        document.body.removeChild(dragImage);
        dragImageTimeoutRef.current = null;
      }, 0);

      setActiveDrag({
        type: "assets-multiple",
        payload: assetIds,
        metadata: { count: assetIds.length, sourceId: asset.id }
      });
    },
    [selectedAssetIds, handleSelectAsset, setActiveDrag, selectedAssets, results]
  );

  const handleDragEnd = useCallback(() => {
    clearDrag();
  }, [clearDrag]);

  const createAssetHandlers = useCallback(
    (asset: AssetWithPath) => ({
      onDragStart: (e: React.DragEvent) => handleDragStart(e, asset),
      onClick: (e: React.MouseEvent) => {
        e.stopPropagation();
        handleSelectAsset(asset.id);
      },
      onDoubleClick: () => onAssetDoubleClick?.(asset),
      onContextMenu: (e: React.MouseEvent) => handleContextMenu(e, asset.id),
      onKeyDown: (e: React.KeyboardEvent) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          e.stopPropagation();
          handleSelectAsset(asset.id);
        }
      }
    }),
    [handleDragStart, handleSelectAsset, onAssetDoubleClick, handleContextMenu]
  );

  const formatDate = (dateString: string) => {
    const date = new Date(dateString);
    return date.toLocaleDateString();
  };

  const getAssetType = (contentType: string) => {
    return getAssetCategory(contentType);
  };

  const showDetails = containerWidth > 600;

  if (results.length === 0) {
    return (
      <Box
        css={rootStyles}
        className="global-search-results global-search-empty"
      >
        <div className="global-search-results-container search-results-container">
          <div className="global-search-results-header search-results-header">
            <Text className="global-search-results-title search-results-title">
              {t("i18n-next43-assets-navigation.globalSearch.searchResults")}
            </Text>
            <Text className="global-search-results-count search-results-count">
              {isSearching
                ? t("i18n-next43-assets-navigation.globalSearch.searchingFor", {
                    query: globalSearchQuery
                  })
                : t("i18n-next43-assets-navigation.globalSearch.noResultsFor", {
                    query: globalSearchQuery
                  })}
            </Text>
          </div>
          <div
            className="global-search-empty-results empty-results"
            data-testid="global-search-no-results"
          >
            {isSearching ? (
              <LoadingSpinner
                size="small"
                text={t("i18n-next43-assets-navigation.globalSearch.searching")}
              />
            ) : (
              <EmptyState
                size="small"
                variant="no-results"
                title={t(
                  "i18n-next43-assets-navigation.globalSearch.noMatchingAssets"
                )}
              />
            )}
          </div>
        </div>
      </Box>
    );
  }

  return (
    <Box
      css={rootStyles}
      className="global-search-results global-search-with-results"
      data-testid="global-search-results"
    >
      <div className="global-search-results-container search-results-container">
        <div className="global-search-results-header search-results-header">
          <Text className="global-search-results-title search-results-title">
            {t("i18n-next43-assets-navigation.globalSearch.searchResults")}
          </Text>
          <Text
            className="global-search-results-count search-results-count"
            data-testid="global-search-results-count"
          >
            {serverTotalCount !== null &&
            (serverTotalCount > results.length || hasMore)
              ? `${t("i18n-next43-assets-navigation.globalSearch.resultCount", {
                  count: serverTotalCount,
                  query: globalSearchQuery
                })} · ${t("pass3_17.templates.visibleCount", {
                  visible: results.length,
                  total: serverTotalCount
                })}`
              : t("i18n-next43-assets-navigation.globalSearch.resultCount", {
                  count: serverTotalCount ?? results.length,
                  query: globalSearchQuery
                })}
          </Text>
        </div>

        <div
          className="global-search-results-content search-results-content"
          data-testid="global-search-results-list"
          onScroll={handleResultsScroll}
        >
          {results.map((asset) => {
            const isSelected = selectedAssetIdSet.has(asset.id);
            const assetType = getAssetType(asset.content_type);
            const assetSize = asset.size;
            const hasVisualContent =
              (assetType === "image" || assetType === "video") &&
              asset.get_url &&
              asset.get_url !== "/images/placeholder.png";

            const assetHandlers = createAssetHandlers(asset);

            return (
              <div
                key={asset.id}
                className={`global-search-result-item search-result-item ${isSelected ? "selected global-search-selected" : ""
                  }`}
                role="button"
                tabIndex={0}
                aria-label={asset.name}
                draggable={true}
                onDragStart={assetHandlers.onDragStart}
                onDragEnd={handleDragEnd}
                onClick={assetHandlers.onClick}
                onKeyDown={assetHandlers.onKeyDown}
                onDoubleClick={assetHandlers.onDoubleClick}
                onContextMenu={assetHandlers.onContextMenu}
                data-testid={`global-search-result-${asset.id}`}
                data-asset-id={asset.id}
                data-asset-name={asset.name}
              >
                {hasVisualContent ? (
                  <SearchResultThumbnail
                    asset={asset}
                    title={t(
                      "i18n-next43-assets-navigation.globalSearch.thumbnail",
                      { contentType: asset.content_type }
                    )}
                  />
                ) : (
                  <div className="global-search-result-icon result-item-icon">
                    <IconForType
                      iconName={assetType}
                      showTooltip={false}
                      containerStyle={{
                        width: "32px",
                        height: "32px",
                        transform: "scale(0.85)"
                      }}
                    />
                  </div>
                )}

                <div className="global-search-result-content result-item-content">
                  <div
                    className="global-search-result-name result-item-name"
                    data-testid="global-search-result-name"
                  >
                    {asset.name}
                    {asset.duration && (
                      <span className="global-search-result-duration result-duration">
                        {" "}
                        ({secondsToHMS(asset.duration)})
                      </span>
                    )}
                  </div>

                  {asset.match && asset.match.field !== "title" && (
                    <div
                      className="global-search-result-match result-item-match"
                      data-testid="global-search-result-match"
                    >
                      {asset.match.snippet
                        ? t("librarySearch.matchedIn", {
                            field: t(`librarySearch.field.${asset.match.field}`),
                            snippet: asset.match.snippet
                          })
                        : t(`librarySearch.field.${asset.match.field}`)}
                    </div>
                  )}

                  {showDetails && (
                    <div className="global-search-result-details result-item-details">
                      {assetSize && assetSize > 0 && (
                        <span className="global-search-result-size">
                          {formatFileSize(assetSize)}
                        </span>
                      )}
                      <span className="global-search-result-date">
                        {formatDate(asset.created_at)}
                      </span>
                      <span className="global-search-result-type">
                        {asset.content_type.split("/")[1] || ""}
                      </span>
                    </div>
                  )}

                  <div className="global-search-result-location result-item-location">
                    <div
                      className="global-search-folder-breadcrumb folder-breadcrumb"
                      data-testid="global-search-folder-path"
                    >
                      <FolderIcon
                        fontSize="small"
                        className="global-search-folder-icon"
                      />
                      <span className="global-search-folder-path">
                        {asset.folder_path}
                      </span>
                    </div>
                    {onNavigateToFolder && (
                      <Tooltip
                        title={t(
                          "i18n-next43-assets-navigation.globalSearch.goToFolder"
                        )}
                      >
                        <EditorButton
                          className="global-search-navigate-btn folder-navigate-btn"
                          density="compact"
                          variant="text"
                          startIcon={<NavigateIcon />}
                          onClick={(e) => {
                            e.stopPropagation();
                            onNavigateToFolder(
                              asset.folder_id,
                              asset.folder_path,
                              asset.project_id
                            );
                          }}
                          data-testid="global-search-navigate-folder"
                          data-folder-id={asset.folder_id}
                        ></EditorButton>
                      </Tooltip>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
          {(hasMore || isLoadingMore) && (
            <FlexRow
              justify="center"
              align="center"
              sx={{ py: SPACING.lg }}
              data-testid="global-search-load-more-container"
            >
              {isLoadingMore ? (
                <LoadingSpinner size="small" />
              ) : (
                <EditorButton
                  variant="outlined"
                  density="compact"
                  onClick={() => void handleLoadMore()}
                  data-testid="global-search-load-more"
                >
                  {t("batch2_14.progress.loadMore")}
                </EditorButton>
              )}
            </FlexRow>
          )}
        </div>
      </div>
    </Box>
  );
};

export default memo(GlobalSearchResults);
