import { memo, useCallback } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";

import { FlexColumn, RailButton, SPACING } from "../ui_primitives";
import {
  isDocumentPanelView,
  isMorePanelView,
  leftPanelTopLevel
} from "../../config/quickAccessCategories";
import type { LeftPanelTopLevelCategory } from "../../config/quickAccessCategories";
import type { LeftPanelView } from "../../stores/PanelStore";
import { useSimpleMode } from "../../hooks/useSimpleMode";
import { SIMPLE_VIEW_LABEL_KEYS } from "../simple_mode/simpleViewLabels";

/**
 * Rail labels whose translation key differs from the view id. Files says
 * "Project files" so it is not read as the Library (study 26, A9).
 */
const RAIL_LABEL_KEYS: Partial<Record<LeftPanelView, string>> = {
  files: "projectFiles"
};

/** The visible label, and accessible name, of a rail destination. */
export const railLabel = (
  category: LeftPanelTopLevelCategory,
  t: TFunction,
  simple = false
): string =>
  simple && SIMPLE_VIEW_LABEL_KEYS[category.id]
    ? t(`simple_entry.rail.${SIMPLE_VIEW_LABEL_KEYS[category.id]}`)
    : t(
    `i18n-next50-node-menu.quickAccess.${RAIL_LABEL_KEYS[category.id] ?? category.id}`,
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
  readonly simple: boolean;
  readonly onCategoryClick: (id: LeftPanelView) => void;
}

const QuickAccessButton = ({
  category,
  active,
  simple,
  onCategoryClick
}: QuickAccessButtonProps) => {
  const { t } = useTranslation();
  const label = railLabel(category, t, simple);
  const handleClick = useCallback(
    () => onCategoryClick(category.id),
    [category.id, onCategoryClick]
  );

  return (
    <RailButton
      tabIndex={-1}
      label={label}
      active={active}
      onClick={handleClick}
      icon={category.icon}
    />
  );
};

/**
 * Vertical list of left-panel top-level views, each an icon over its label.
 * Returns just the buttons — the parent provides container styling via
 * `.vertical-toolbar`.
 */
const QuickAccessSidebar = memo<QuickAccessSidebarProps>(
  ({ activeCategory, onCategoryClick, hiddenViews = [] }) => {
    const simple = useSimpleMode();
    // In simple mode the Library panel opens from More, not from Media.
    const moreActive = isMorePanelView(activeCategory, simple);
    return (
      <FlexColumn className="quick-access-top" gap={SPACING.xs}>
        {leftPanelTopLevel(simple).filter(
          (category) => !hiddenViews.includes(category.id)
        ).map((category) => (
          <QuickAccessButton
            key={category.id}
            category={category}
            active={
              category.id === "documents"
                ? isDocumentPanelView(activeCategory)
                : category.id === "more"
                ? moreActive
                : activeCategory === category.id && !moreActive
            }
            simple={simple}
            onCategoryClick={onCategoryClick}
          />
        ))}
      </FlexColumn>
    );
  }
);

QuickAccessSidebar.displayName = "QuickAccessSidebar";

export default QuickAccessSidebar;
