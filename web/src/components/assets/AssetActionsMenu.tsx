import React, { useCallback, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import TuneIcon from "@mui/icons-material/Tune";
import ArrowDropDownIcon from "@mui/icons-material/ArrowDropDown";
import FileUploadIcon from "@mui/icons-material/FileUpload";
import FilterAltOffIcon from "@mui/icons-material/FilterAltOff";
import StarIcon from "@mui/icons-material/Star";
import StarBorderIcon from "@mui/icons-material/StarBorder";
import SmartToyOutlinedIcon from "@mui/icons-material/SmartToyOutlined";
import TravelExploreIcon from "@mui/icons-material/TravelExplore";
import UnfoldLessIcon from "@mui/icons-material/UnfoldLess";
import UnfoldMoreIcon from "@mui/icons-material/UnfoldMore";
import AssetSearchInput from "./AssetSearchInput";
import AssetActions from "./AssetActions";
import AssetProjectFilter from "./AssetProjectFilter";
import OpenverseDialog from "./OpenverseDialog";
import SearchErrorBoundary from "../SearchErrorBoundary";
import { useAssetGridStore } from "../../stores/AssetGridStore";
import { useAssetSelection } from "../../hooks/assets/useAssetSelection";
import useAssets from "../../serverState/useAssets";
import type { Asset } from "../../stores/ApiTypes";
import { ASSET_GROUP_KEYS } from "./assetGridUtils";
import {
  ToolbarIconButton,
  UploadButton,
  ContextMenu,
  MenuItemPrimitive,
  FlexRow,
  Box,
  Chip,
  Divider,
  EditorButton,
  TruncatedText,
  CONTROL,
  SPACING
} from "../ui_primitives";
import isEqual from "../../utils/isEqual";

interface AssetActionsMenuProps {
  maxItemSize: number;
  onUploadFiles?: (files: File[]) => void;
  isFullscreenAssets?: boolean;
  /** Hide the inner project dropdown when a parent scope switcher owns it. */
  hideProjectFilter?: boolean;
  /** Render the Collapse/Expand all groups toggle as a compact toolbar icon. */
  showCollapseAll?: boolean;
  /** Visible assets currently rendered by the grid, used for Select All. */
  visibleAssets?: Asset[];
}

/**
 * The asset browser toolbar. The fullscreen page has room for labeled
 * controls on one row: search, view options, filters, then Openverse and
 * Upload. The sidebar keeps icon buttons and folds search and view options
 * behind the options toggle.
 */
const AssetActionsMenu: React.FC<AssetActionsMenuProps> = ({
  maxItemSize,
  onUploadFiles,
  isFullscreenAssets = false,
  hideProjectFilter = false,
  showCollapseAll = false,
  visibleAssets
}) => {
  const { t } = useTranslation("translation", { keyPrefix: "i18n-next9" });
  const { t: tGrid } = useTranslation("translation", {
    keyPrefix: "i18n-next42-assets-grid"
  });
  const setAssetSearchTerm = useAssetGridStore(
    (state) => state.setAssetSearchTerm
  );
  const favoritesOnly = useAssetGridStore((state) => state.favoritesOnly);
  const setFavoritesOnly = useAssetGridStore(
    (state) => state.setFavoritesOnly
  );
  const modelFilter = useAssetGridStore((state) => state.modelFilter);
  const setModelFilter = useAssetGridStore((state) => state.setModelFilter);
  const typeFilter = useAssetGridStore((state) => state.typeFilter);
  const collapsedAssetGroups = useAssetGridStore(
    (state) => state.collapsedAssetGroups
  );
  const setCollapsedAssetGroups = useAssetGridStore(
    (state) => state.setCollapsedAssetGroups
  );
  const isGlobalSearchActive = useAssetGridStore(
    (state) => state.isGlobalSearchActive
  );
  const isGlobalSearchMode = useAssetGridStore(
    (state) => state.isGlobalSearchMode
  );
  const globalSearchResults = useAssetGridStore(
    (state) => state.globalSearchResults
  );
  const [modelFilterAnchor, setModelFilterAnchor] =
    useState<HTMLElement | null>(null);
  const { folderFilesFiltered, modelOptions, typeCounts } = useAssets();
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
  const [expanded, setExpanded] = useState(false);
  const [openverseOpen, setOpenverseOpen] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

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
  }, [anyExpanded, collapsedAssetGroups, visibleGroups, setCollapsedAssetGroups]);

  // In fullscreen the search and view options are always visible; in the
  // sidebar they are toggled by the options button.
  const showOptions = expanded || isFullscreenAssets;

  const onLocalSearchChange = useCallback(
    (newSearchTerm: string) => {
      setAssetSearchTerm(newSearchTerm);
    },
    [setAssetSearchTerm]
  );

  const handleFileInput = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => {
      const files = Array.from(event.target.files ?? []);
      if (files.length > 0) {
        onUploadFiles?.(files);
      }
      event.target.value = "";
    },
    [onUploadFiles]
  );

  const modelFilterLabel = modelFilter
    ? (modelOptions.find((m) => m.id === modelFilter)?.label ?? modelFilter)
    : t("assets.anyModel");
  // Offer the model filter only when the view holds generated assets, or a
  // model is already picked and has to stay clearable.
  const showModelFilter = modelOptions.length > 0 || modelFilter !== null;

  const filters = (
    <>
      {!hideProjectFilter && <AssetProjectFilter />}
      <Chip
        compact
        icon={favoritesOnly ? <StarIcon /> : <StarBorderIcon />}
        label={t("assets.favorites")}
        active={favoritesOnly}
        onClick={() => setFavoritesOnly(!favoritesOnly)}
      />
      {showModelFilter && (
        <EditorButton
          variant="text"
          color={modelFilter ? "primary" : "inherit"}
          density="compact"
          startIcon={<SmartToyOutlinedIcon />}
          endIcon={<ArrowDropDownIcon />}
          tooltip={t("assets.filterByModel")}
          aria-haspopup="menu"
          onClick={(e) => setModelFilterAnchor(e.currentTarget)}
          sx={{ maxWidth: 200 }}
        >
          <TruncatedText component="span" sx={{ fontSize: "inherit" }}>
            {modelFilterLabel}
          </TruncatedText>
        </EditorButton>
      )}
    </>
  );

  const createActions = isFullscreenAssets ? (
    <FlexRow align="center" gap={SPACING.sm} sx={{ ml: "auto" }}>
      <EditorButton
        variant="outlined"
        density="compact"
        startIcon={<TravelExploreIcon />}
        tooltip={t("assets.openverseImagesAudioTooltip")}
        onClick={() => setOpenverseOpen(true)}
      >
        {t("assets.openverse")}
      </EditorButton>
      <input
        ref={fileInputRef}
        type="file"
        hidden
        multiple
        onChange={handleFileInput}
      />
      <EditorButton
        variant="contained"
        density="compact"
        startIcon={<FileUploadIcon />}
        tooltip={t("assets.uploadDropTooltip")}
        onClick={() => fileInputRef.current?.click()}
      >
        {t("assets.upload")}
      </EditorButton>
    </FlexRow>
  ) : (
    <FlexRow
      align="center"
      gap={SPACING.micro}
      sx={{ ml: "auto", pl: SPACING.micro }}
    >
      <Divider
        orientation="vertical"
        flexItem
        sx={{ my: SPACING.micro, mr: SPACING.micro }}
      />
      {showCollapseAll && typeFilter === "all" && visibleGroups.length > 1 && (
        <ToolbarIconButton
          icon={anyExpanded ? <UnfoldLessIcon /> : <UnfoldMoreIcon />}
          tooltip={
            anyExpanded
              ? tGrid("filters.collapseAll")
              : tGrid("filters.expandAll")
          }
          onClick={handleToggleCollapseAll}
          tooltipPlacement="top"
          nodrag={false}
        />
      )}
      <ToolbarIconButton
        icon={<TravelExploreIcon />}
        tooltip={t("assets.openverseMediaTooltip")}
        onClick={() => setOpenverseOpen(true)}
        tooltipPlacement="top"
        nodrag={false}
      />
      <UploadButton
        onFileSelect={(files) => onUploadFiles?.(files)}
        iconVariant="file"
        tooltip={t("assets.uploadFilesTooltip")}
        multiple
      />
    </FlexRow>
  );

  const search = (
    <SearchErrorBoundary fallbackTitle={t("assets.searchInputError")}>
      <AssetSearchInput
        onLocalSearchChange={onLocalSearchChange}
        focusOnTyping={false}
        focusSearchInput={false}
        width={240}
      />
    </SearchErrorBoundary>
  );

  return (
    <Box
      className="asset-menu"
      sx={{
        width: "100%",
        // The compact Favorites chip is 24px tall, too small to hit with a finger.
        "@media (pointer: coarse)": {
          "& .MuiChip-root": { height: CONTROL.height.md }
        }
      }}
    >
      {isFullscreenAssets ? (
        <FlexRow
          className="asset-menu-toolbar"
          align="center"
          gap={SPACING.md}
          wrap
          sx={{ px: SPACING.md, py: SPACING.sm }}
        >
          {search}
          <AssetActions
            handleSelectAllAssets={handleSelectAllAssets}
            maxItemSize={maxItemSize}
          />
          {filters}
          {createActions}
        </FlexRow>
      ) : (
        <>
          <FlexRow
            className="asset-menu-toolbar"
            align="center"
            gap={SPACING.xs}
            wrap
            sx={{
              px: SPACING.micro,
              py: SPACING.micro
            }}
          >
            <ToolbarIconButton
              icon={<TuneIcon />}
              tooltip={
                expanded
                  ? t("assets.hideSearchOptions")
                  : t("assets.showSearchOptions")
              }
              onClick={() => setExpanded((prev) => !prev)}
              tooltipPlacement="top"
              nodrag={false}
              active={expanded}
            />
            {filters}
            {createActions}
          </FlexRow>
          {showOptions && (
            <SidebarOptionsRow>
              {search}
              <AssetActions
                handleSelectAllAssets={handleSelectAllAssets}
                maxItemSize={maxItemSize}
              />
            </SidebarOptionsRow>
          )}
        </>
      )}

      {openverseOpen && (
        <OpenverseDialog open onClose={() => setOpenverseOpen(false)} />
      )}

      <ContextMenu
        open={Boolean(modelFilterAnchor)}
        anchorEl={modelFilterAnchor}
        onClose={() => setModelFilterAnchor(null)}
        anchorOrigin={{ vertical: "bottom", horizontal: "left" }}
        transformOrigin={{ vertical: "top", horizontal: "left" }}
      >
        <MenuItemPrimitive
          label={t("assets.anyModel")}
          icon={<FilterAltOffIcon />}
          checkable="radio"
          checked={modelFilter === null}
          onClick={() => {
            setModelFilter(null);
            setModelFilterAnchor(null);
          }}
        />
        {modelOptions.map((model) => (
          <MenuItemPrimitive
            key={model.id}
            label={model.label}
            icon={<SmartToyOutlinedIcon />}
            checkable="radio"
            checked={modelFilter === model.id}
            onClick={() => {
              setModelFilter(model.id);
              setModelFilterAnchor(null);
            }}
          />
        ))}
      </ContextMenu>
    </Box>
  );
};

/** The sidebar's folded-out search and view options, stacked under the toolbar. */
const SidebarOptionsRow: React.FC<{ children: React.ReactNode }> = ({
  children
}) => (
  <FlexRow
    className="asset-menu-with-global-search"
    align="center"
    gap={SPACING.sm}
    wrap
    sx={{
      px: SPACING.micro,
      py: SPACING.xs,
      // On a phone-width grid the search gets its own full-width row instead
      // of a 240px field with the view options squeezed beside it.
      "@container (max-width: 520px)": {
        "& .asset-search-input-container": { maxWidth: "none !important" }
      }
    }}
  >
    {children}
  </FlexRow>
);

export default React.memo(AssetActionsMenu, isEqual);
