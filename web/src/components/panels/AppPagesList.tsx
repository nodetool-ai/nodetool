import React from "react";
import { useTranslation } from "react-i18next";

import { useAppMenuActions } from "./useAppMenuActions";
import {
  BORDER_RADIUS,
  Caption,
  CONTROL,
  FlexColumn,
  ICON_SIZE,
  ListGroup,
  ListItemRow,
  SectionHeader,
  SPACING
} from "../ui_primitives";
import "./AppPagesList.css";

const PAGE_ROW_SX = {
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

const PAGE_ROW_TEXT_SX = {
  "& .MuiListItemText-primary": {
    color: "text.primary"
  }
} as const;

interface AppPagesListProps {
  /** Dismisses the sheet so the opened destination isn't hidden behind it. */
  readonly onAction: () => void;
  /** Labels these destinations as a section of the consolidated panel. */
  readonly showSectionTitle?: boolean;
}

/**
 * The app-level destinations (Examples, Tutorials, Costs, Help, Downloads, …)
 * as rows in the rail's More panel. Entries with placement "palette" stay out:
 * they have another door on every screen.
 */
const AppPagesList: React.FC<AppPagesListProps> = ({
  onAction,
  showSectionTitle = false
}) => {
  const { t } = useTranslation();
  const actions = useAppMenuActions(onAction);
  const filteredActions = actions.filter(
    (action) => action.placement === "more"
  );

  return (
    <FlexColumn className="nt-web-app-pages-list-054d45-sx-1">
      {showSectionTitle && filteredActions.length > 0 && (
        <SectionHeader
          title={t("i18n-next58.panels.application")}
          size="small"
        />
      )}
      <ListGroup compact flush>
        {filteredActions.map((action) => (
          <ListItemRow
            key={action.key}
            onClick={action.onClick}
            buttonSx={PAGE_ROW_SX}
            textSx={PAGE_ROW_TEXT_SX}
            icon={action.icon}
            primary={action.label}
          >
            {action.secondary && (
              <Caption color="secondary">{action.secondary}</Caption>
            )}
          </ListItemRow>
        ))}
      </ListGroup>
    </FlexColumn>
  );
};

AppPagesList.displayName = "AppPagesList";

export default AppPagesList;
