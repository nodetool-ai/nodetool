import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { ChevronRightOutlinedIcon } from "@nodetool-ai/ui/icons";

import {
  LEFT_PANEL_MORE_GROUPS,
  type LeftPanelTopLevelCategory
} from "../../config/quickAccessCategories";
import type { LeftPanelView } from "../../stores/PanelStore";
import {
  BORDER_RADIUS,
  CONTROL,
  FlexColumn,
  ICON_SIZE,
  ListGroup,
  ListItemRow,
  ScrollArea,
  SectionHeader,
  SPACING,
  PanelHeader
} from "../ui_primitives";
import AppPagesList from "./AppPagesList";
import "./MorePanel.css";

interface MorePanelProps {
  readonly onSelectView: (view: LeftPanelView) => void;
  readonly hiddenViews?: readonly LeftPanelView[];
  readonly onAppPageAction?: () => void;
  readonly onClose?: () => void;
  readonly isMobile?: boolean;
}

interface MorePanelCategoryRowProps {
  readonly category: LeftPanelTopLevelCategory;
  readonly onSelectView: (view: LeftPanelView) => void;
}

const EMPTY_VIEWS: readonly LeftPanelView[] = [];
const NOOP = (): void => undefined;

const GROUP_LABEL_KEYS: Readonly<Record<string, string>> = {
  project: "i18n-next31.more.group.project",
  "agent-tools": "i18n-next31.more.group.agent-tools"
};

const CATEGORY_KEY_BY_ID: Partial<Record<LeftPanelView, string>> = {
  files: "files",
  skills: "skills"
};

const MORE_ROW_SX = {
  minHeight: CONTROL.height.lg,
  borderRadius: BORDER_RADIUS.sm,
  gap: SPACING.md,
  px: SPACING.md,
  py: SPACING.xs,
  color: "text.primary",
  "& .MuiListItemIcon-root": {
    minWidth: ICON_SIZE.lg,
    color: "text.secondary",
    "& svg": { fontSize: ICON_SIZE.md, "--nt-icon-size": `${ICON_SIZE.md}px` }
  }
} as const;

const MORE_ROW_TEXT_SX = {
  "& .MuiListItemText-primary": {
    color: "text.primary"
  }
} as const;

const MorePanelCategoryRow = ({
  category,
  onSelectView
}: MorePanelCategoryRowProps) => {
  const handleClick = useCallback(
    () => onSelectView(category.id),
    [category.id, onSelectView]
  );

  return (
    <ListItemRow
      icon={category.icon}
      primary={category.label}
      secondary={category.description}
      buttonSx={MORE_ROW_SX}
      textSx={MORE_ROW_TEXT_SX}
      onClick={handleClick}
    >
      <ChevronRightOutlinedIcon
        className="nt-web-more-panel-266664-sx-1"
        aria-hidden
      />
    </ListItemRow>
  );
};

const MorePanel: React.FC<MorePanelProps> = ({
  onSelectView,
  hiddenViews = EMPTY_VIEWS,
  onAppPageAction,
  onClose,
  isMobile = false
}) => {
  const { t } = useTranslation();
  const filteredGroups = LEFT_PANEL_MORE_GROUPS.map((group) => {
    const groupKey = GROUP_LABEL_KEYS[group.id];
    const translatedGroup = groupKey
      ? t(groupKey, { defaultValue: group.label })
      : group.label;
    const categories = group.categories
      .map((category) => {
        const key = CATEGORY_KEY_BY_ID[category.id];
        return {
          ...category,
          label: key
            ? t(`i18n-cont-panels-12.left.categories.${key}`, {
                defaultValue: category.label
              })
            : category.label,
          description: key
            ? t(`i18n-cont-panels-12.left.categoryDescriptions.${key}`, {
                defaultValue: category.description
              })
            : category.description
        };
      })
      .filter((category) => !hiddenViews.includes(category.id));
    return { ...group, label: translatedGroup, categories };
  }).filter((group) => group.categories.length > 0);

  return (
    <FlexColumn fullHeight>
      {!isMobile && (
        <PanelHeader
          title={t("i18n-next31.more.title")}
          description={t("i18n-next31.more.description")}
          onClose={onClose}
        />
      )}
      <ScrollArea
        fullHeight
        thin
        className="nt-web-more-panel-266664-sx-2"
      >
        <FlexColumn
          gap={SPACING.lg}
          className={
            isMobile
              ? "nt-web-more-panel-266664-sx-3 nt-web-more-panel-266664-sx-3-mobile"
              : "nt-web-more-panel-266664-sx-3"
          }
        >
          {filteredGroups.map((group) => (
            <FlexColumn key={group.id}>
              <SectionHeader title={group.label} size="small" />
              <ListGroup compact flush>
                {group.categories.map((category) => (
                  <MorePanelCategoryRow
                    key={category.id}
                    category={category}
                    onSelectView={onSelectView}
                  />
                ))}
              </ListGroup>
            </FlexColumn>
          ))}
          <AppPagesList
            onAction={onAppPageAction ?? NOOP}
            showSectionTitle
          />
        </FlexColumn>
      </ScrollArea>
    </FlexColumn>
  );
};

export default MorePanel;
