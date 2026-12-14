import { memo, useCallback } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";

import {
  Divider,
  FlexColumn,
  RailButton,
  SPACING,
  getSpacingPx
} from "../ui_primitives";
import {
  isMorePanelView,
  LEFT_PANEL_TAB_DESTINATIONS,
  LEFT_PANEL_TOP_LEVEL,
  RAIL_VIEW_LABEL_KEYS
} from "../../config/quickAccessCategories";
import type { LeftPanelTopLevelCategory } from "../../config/quickAccessCategories";
import type { LeftPanelView } from "../../stores/PanelStore";

/** The visible label, and accessible name, of a rail destination. */
export const railLabel = (
  category: LeftPanelTopLevelCategory,
  t: TFunction
): string =>
  RAIL_VIEW_LABEL_KEYS[category.id]
    ? t(`simple_entry.rail.${RAIL_VIEW_LABEL_KEYS[category.id]}`)
    : t(
        `i18n-next50-node-menu.quickAccess.${category.id}`,
        { defaultValue: category.label }
      );

interface QuickAccessSidebarProps {
  readonly activeCategory: LeftPanelView | "";
  readonly onCategoryClick: (id: LeftPanelView) => void;
  readonly hiddenViews?: readonly LeftPanelView[];
}

interface QuickAccessButtonProps {
  readonly category: LeftPanelTopLevelCategory;
  readonly active: boolean;
  readonly onCategoryClick: (id: LeftPanelView) => void;
}

const QuickAccessButton = ({
  category,
  active,
  onCategoryClick
}: QuickAccessButtonProps) => {
  const { t } = useTranslation();
  const label = railLabel(category, t);
  const handleClick = useCallback(
    () => onCategoryClick(category.id),
    [category.id, onCategoryClick]
  );

  return (
    <RailButton
      label={label}
      active={active}
      onClick={handleClick}
      icon={category.icon}
    />
  );
};

const TAB_DESTINATION_IDS: ReadonlySet<LeftPanelView> = new Set(
  LEFT_PANEL_TAB_DESTINATIONS.map((category) => category.id)
);

/**
 * Vertical list of left-panel top-level views, each an icon over its label.
 * Group 1 holds workspace tab destinations (`Documents`, `References`) above
 * a horizontal divider; Group 2 holds drawers (`Chats`, `Library`, `Files`,
 * `More`, and editor-only `Nodes`).
 */
const QuickAccessSidebar = memo<QuickAccessSidebarProps>(
  ({ activeCategory, onCategoryClick, hiddenViews = [] }) => {
    const { t } = useTranslation();
    const visibleCategories = LEFT_PANEL_TOP_LEVEL.filter(
      (category) => !hiddenViews.includes(category.id)
    );
    const tabDestinations = visibleCategories.filter((category) =>
      TAB_DESTINATION_IDS.has(category.id)
    );
    const drawerDestinations = visibleCategories.filter(
      (category) => !TAB_DESTINATION_IDS.has(category.id)
    );

    const renderButton = (category: LeftPanelTopLevelCategory) => (
      <QuickAccessButton
        key={category.id}
        category={category}
        active={
          category.id === "more"
            ? isMorePanelView(activeCategory)
            : activeCategory === category.id
        }
        onCategoryClick={onCategoryClick}
      />
    );

    return (
      <FlexColumn
        component="nav"
        aria-label={t(
          "i18n-cont-panels-12.left.workspaceNavigation",
          "Workspace navigation"
        )}
        className="quick-access-top"
        gap={SPACING.xs}
      >
        {tabDestinations.map(renderButton)}
        {tabDestinations.length > 0 && drawerDestinations.length > 0 && (
          <Divider
            spacing="compact"
            sx={(theme) => ({
              width: getSpacingPx(SPACING.xxxl),
              alignSelf: "center",
              flexShrink: 0,
              borderColor: theme.vars.palette.c_overlay_strong
            })}
          />
        )}
        {drawerDestinations.map(renderButton)}
      </FlexColumn>
    );
  }
);

QuickAccessSidebar.displayName = "QuickAccessSidebar";

export default QuickAccessSidebar;
