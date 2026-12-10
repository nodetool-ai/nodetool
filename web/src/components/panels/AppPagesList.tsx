/** @jsxImportSource @emotion/react */
import { css } from "@emotion/react";
import React, { useMemo } from "react";
import { useTheme } from "@mui/material/styles";
import type { Theme } from "@mui/material/styles";
import { useTranslation } from "react-i18next";

import { useAppMenuActions } from "./useAppMenuActions";
import {
  Caption,
  CONTROL,
  Divider,
  ListGroup,
  ListItemRow,
  SectionHeader,
  SPACING,
  getSpacingPx
} from "../ui_primitives";

const PAGE_ROW_SX = {
  minHeight: CONTROL.height.xl,
  gap: SPACING.md,
  px: SPACING.xl
} as const;

const styles = (theme: Theme) =>
  css({
    paddingBottom: getSpacingPx(SPACING.xl),
    "& .row-icon": {
      display: "flex",
      flexShrink: 0,
      color: theme.vars.palette.text.secondary,
      "& svg": {
        fontSize: "var(--fontSizeBig)"
      }
    }
  });

interface AppPagesListProps {
  /** Dismisses the sheet so the opened destination isn't hidden behind it. */
  readonly onAction: () => void;
  /** Labels these destinations as a section of the consolidated panel. */
  readonly showSectionTitle?: boolean;
}

/**
 * The app-level destinations (Tutorials, Help, Downloads, …) as rows in the
 * rail's More panel, on desktop and in the mobile browse sheet. Entries with
 * placement "palette" stay out: they have a door on every screen.
 */
const AppPagesList: React.FC<AppPagesListProps> = ({
  onAction,
  showSectionTitle = false
}) => {
  const theme = useTheme();
  const { t } = useTranslation();
  const listStyles = useMemo(() => styles(theme), [theme]);
  const actions = useAppMenuActions(onAction);
  const filteredActions = actions.filter(
    (action) => action.placement === "more"
  );

  return (
    <div css={listStyles}>
      {showSectionTitle && filteredActions.length > 0 && (
        <SectionHeader
          title={t("i18n-next58.panels.application")}
          size="small"
        />
      )}
      <ListGroup compact flush>
        {filteredActions.map((action) => (
          <React.Fragment key={action.key}>
            <ListItemRow
              onClick={action.onClick}
              buttonSx={PAGE_ROW_SX}
              icon={
                <span className="row-icon" aria-hidden>
                  {action.icon}
                </span>
              }
              primary={action.label}
            >
              {action.secondary && (
                <Caption color="secondary">{action.secondary}</Caption>
              )}
            </ListItemRow>
            {action.dividerAfter && <Divider />}
          </React.Fragment>
        ))}
      </ListGroup>
    </div>
  );
};

AppPagesList.displayName = "AppPagesList";

export default AppPagesList;
