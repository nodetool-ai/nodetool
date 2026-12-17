import React, { memo, useCallback, useMemo, useState, type MouseEvent } from "react";
import { useTranslation } from "react-i18next";
import KeyboardArrowDownOutlinedIcon from "@mui/icons-material/KeyboardArrowDownOutlined";
import UnfoldLessIcon from "@mui/icons-material/UnfoldLess";
import UnfoldMoreIcon from "@mui/icons-material/UnfoldMore";
import useAssets from "../../serverState/useAssets";
import { useAssetGridStore } from "../../stores/AssetGridStore";
import {
  Box,
  Chip,
  ContextMenu,
  CONTROL,
  EditorButton,
  FlexRow,
  MenuItemPrimitive,
  SPACING
} from "../ui_primitives";
import { ASSET_GROUP_KEYS, AssetGroupKey } from "./assetGridUtils";
import { AssetGroupIcon } from "./assetGroupIcons";
import { assetTypeLabel } from "./assetTypeLabels";

const ChipLabel: React.FC<{ label: string; count: number }> = ({
  label,
  count
}) => (
  <>
    {label}
    <Box component="span" sx={{ ml: SPACING.xs, color: "text.secondary" }}>
      {count}
    </Box>
  </>
);

/**
 * One chip per file type in the folder, with its count, so a large folder can
 * be narrowed to one type in a click. Also folds every type group at once.
 * Hidden when the folder holds a single type and no type is filtered in.
 */
interface AssetTypeFilterBarProps {
  /** Single horizontal scrollable row without the text Collapse all button. */
  compactDrawer?: boolean;
}

const AssetTypeFilterBar: React.FC<AssetTypeFilterBarProps> = ({
  compactDrawer = false
}) => {
  const { t } = useTranslation("translation", {
    keyPrefix: "i18n-next42-assets-grid"
  });
  const { typeCounts } = useAssets();
  const typeFilter = useAssetGridStore((state) => state.typeFilter);
  const setTypeFilter = useAssetGridStore((state) => state.setTypeFilter);
  const collapsedAssetGroups = useAssetGridStore(
    (state) => state.collapsedAssetGroups
  );
  const setCollapsedAssetGroups = useAssetGridStore(
    (state) => state.setCollapsedAssetGroups
  );

  // The picked type stays listed at zero so the filter can still be cleared.
  const groups = useMemo(
    () =>
      ASSET_GROUP_KEYS.filter(
        (key) => typeCounts[key] > 0 || key === typeFilter
      ),
    [typeCounts, typeFilter]
  );
  const total = useMemo(
    () => ASSET_GROUP_KEYS.reduce((sum, key) => sum + typeCounts[key], 0),
    [typeCounts]
  );

  const anyExpanded = groups.some(
    (key) => !collapsedAssetGroups.includes(key)
  );
  const toggleAll = useCallback(() => {
    const others = collapsedAssetGroups.filter(
      (key) => !(groups as string[]).includes(key)
    );
    setCollapsedAssetGroups(anyExpanded ? [...others, ...groups] : others);
  }, [anyExpanded, collapsedAssetGroups, groups, setCollapsedAssetGroups]);

  const pick = useCallback(
    (key: AssetGroupKey) => setTypeFilter(typeFilter === key ? "all" : key),
    [setTypeFilter, typeFilter]
  );

  const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);
  const menuOpen = Boolean(menuAnchor);
  const handleOpenMenu = useCallback(
    (event: MouseEvent<HTMLButtonElement>) => {
      setMenuAnchor(event.currentTarget);
    },
    []
  );
  const handleCloseMenu = useCallback(() => {
    setMenuAnchor(null);
  }, []);
  const handleSelectType = useCallback(
    (next: AssetGroupKey | "all") => {
      setTypeFilter(next);
      setMenuAnchor(null);
    },
    [setTypeFilter]
  );

  if (groups.length <= 1 && typeFilter === "all") {
    return null;
  }

  if (compactDrawer) {
    const activeLabel =
      typeFilter === "all"
        ? t("filters.typeTrigger", { defaultValue: "Type" })
        : t(`types.${typeFilter}`, {
            defaultValue: assetTypeLabel(typeFilter)
          });

    return (
      <Box
        component="span"
        className="asset-type-filter asset-type-filter-compact"
        sx={{ display: "inline-flex", alignItems: "center", flexShrink: 0 }}
      >
        <EditorButton
          variant="outlined"
          color="inherit"
          density="compact"
          endIcon={<KeyboardArrowDownOutlinedIcon />}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          aria-label={t("filters.ariaLabel")}
          onClick={handleOpenMenu}
          sx={(theme) => ({
            borderColor:
              typeFilter === "all" ? "divider" : "primary.main",
            backgroundColor:
              typeFilter === "all"
                ? "transparent"
                : `rgba(${theme.vars.palette.primary.mainChannel} / 0.12)`,
            color: "text.primary",
            px: SPACING.sm,
            minWidth: 0,
            whiteSpace: "nowrap"
          })}
        >
          {activeLabel}
        </EditorButton>
        <ContextMenu
          open={menuOpen}
          anchorEl={menuAnchor}
          onClose={handleCloseMenu}
          anchorOrigin={{ vertical: "bottom", horizontal: "left" }}
          transformOrigin={{ vertical: "top", horizontal: "left" }}
        >
          <MenuItemPrimitive
            checkable="radio"
            checked={typeFilter === "all"}
            label={t("filters.allTypes")}
            shortcut={String(total)}
            onClick={() => handleSelectType("all")}
          />
          {groups.map((key) => (
            <MenuItemPrimitive
              key={key}
              checkable="radio"
              checked={typeFilter === key}
              icon={<AssetGroupIcon group={key} />}
              label={t(`types.${key}`, { defaultValue: assetTypeLabel(key) })}
              shortcut={String(typeCounts[key])}
              onClick={() => handleSelectType(key)}
            />
          ))}
        </ContextMenu>
      </Box>
    );
  }

  return (
    <FlexRow
      className="asset-type-filter"
      role="toolbar"
      aria-label={t("filters.ariaLabel")}
      align="center"
      gap={SPACING.xs}
      wrap
      sx={{
        px: SPACING.md,
        pt: SPACING.sm,
        pb: 0,
        flexShrink: 0,
        // The compact chips are 24px tall, too small to hit with a finger.
        "@media (pointer: coarse)": {
          rowGap: SPACING.sm,
          "& .MuiChip-root": { height: CONTROL.height.md }
        }
      }}
    >
      <Chip
        compact
        label={<ChipLabel label={t("filters.allTypes")} count={total} />}
        active={typeFilter === "all"}
        onClick={() => setTypeFilter("all")}
      />
      {groups.map((key) => (
        <Chip
          key={key}
          compact
          icon={<AssetGroupIcon group={key} />}
          label={
            <ChipLabel
              label={t(`types.${key}`, {
                defaultValue: assetTypeLabel(key)
              })}
              count={typeCounts[key]}
            />
          }
          active={typeFilter === key}
          onClick={() => pick(key)}
        />
      ))}
      {!compactDrawer && typeFilter === "all" && groups.length > 1 && (
        <EditorButton
          variant="text"
          color="inherit"
          density="compact"
          startIcon={anyExpanded ? <UnfoldLessIcon /> : <UnfoldMoreIcon />}
          onClick={toggleAll}
          sx={{ ml: "auto" }}
        >
          {anyExpanded ? t("filters.collapseAll") : t("filters.expandAll")}
        </EditorButton>
      )}
    </FlexRow>
  );
};

export default memo(AssetTypeFilterBar);
