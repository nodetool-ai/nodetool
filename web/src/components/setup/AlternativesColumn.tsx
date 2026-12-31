/**
 * The side column on step 1 of every flow (PRD § 6.3): the other ways in —
 * upload a file, import a shotlist, start blank, open the tutorial. Each is a
 * title, a line of copy, and an action. A path a later phase enables renders
 * disabled with a tooltip naming that phase.
 *
 * Every card here routes: it opens a picker, starts a document, or shows the
 * tutorial. None of them is a choice among the others, so they are navigation
 * cards, not toggles — a `SetupCardButton` left on its default would announce
 * a pressed state the moment anything passed `selected`. The column is a list
 * of routes rather than a group of related controls, which is also what keeps
 * its name on something a screen reader reads.
 */

import React, { memo } from "react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { Box, Caption, FlexColumn, FlexRow, GAP, Text } from "../ui_primitives";
import { SetupCardButton } from "./SetupCardButton";
import "./AlternativesColumn.css";

export interface AlternativeEntry {
  id: string;
  title: string;
  /** One line of copy under the title. */
  description: string;
  onSelect: () => void;
  icon?: ReactNode;
  disabled?: boolean;
  /** Names the phase that enables the path, e.g. "Available in P5". */
  disabledReason?: string;
}

export interface AlternativesColumnProps {
  /**
   * The column's heading and accessible name, e.g. "Other ways to start". It
   * is shown so the cards read as a set of other routes, not as part of the
   * brief beside them.
   */
  label: string;
  alternatives: readonly AlternativeEntry[];
}

const AlternativesColumnInternal: React.FC<AlternativesColumnProps> = ({
  label,
  alternatives
}) => {
  const { t } = useTranslation();
  return (
    <FlexColumn gap={GAP.comfortable}>
      <Caption component="p" color="secondary">
        {label}
      </Caption>
      <FlexColumn
        component="ul"
        aria-label={label}
        gap={GAP.comfortable}
        className="nt-web-alternatives-column-a8f784-sx-1"
      >
        {alternatives.map((alternative) => (
          <Box component="li" key={alternative.id}>
            <SetupCardButton
              role="navigation"
              disabled={alternative.disabled}
              disabledReason={alternative.disabledReason?.startsWith("Available in P")
                ? t("i18n-next33.setup.availableInPhase", { phase: alternative.disabledReason.slice("Available in P".length) })
                : alternative.disabledReason}
              onSelect={alternative.onSelect}
            >
              <FlexRow gap={GAP.normal} align="flex-start">
                {alternative.icon}
                <FlexColumn gap={GAP.micro}>
                  <Text size="normal" component="span">
                    {alternative.title}
                  </Text>
                  <Caption component="span" color="secondary">
                    {alternative.description}
                  </Caption>
                </FlexColumn>
              </FlexRow>
            </SetupCardButton>
          </Box>
        ))}
      </FlexColumn>
    </FlexColumn>
  );
};

export const AlternativesColumn = memo(AlternativesColumnInternal);
AlternativesColumn.displayName = "AlternativesColumn";

export default AlternativesColumn;
