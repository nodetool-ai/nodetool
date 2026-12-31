import React from "react";
import { useTranslation } from "react-i18next";

import { useAppMenuActions } from "./useAppMenuActions";
import {
  Caption,
  FlexColumn,
  ListGroup,
  ListItemRow,
  SectionHeader
} from "../ui_primitives";
import "./AppPagesList.css";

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
            buttonClassName="nt-app-page-row-btn"
            textClassName="nt-app-page-row-text"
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
