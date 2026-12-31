/**
 * Shared project-scoped page header and column container.
 *
 * Keeps Documents, References, and other project pages aligned to the exact
 * same left inset, max width, kicker style (project name only — never repeating
 * the page title), heading, body-sized subtitle, and right-aligned actions.
 */

import { memo, type ReactNode } from "react";
import { Box, FlexColumn, FlexRow, SPACING, Text } from "../ui_primitives";
import "./ProjectPageHeader.css";

/** Shared content column width across project pages, in px. */
export const PROJECT_PAGE_MAX_WIDTH = 1040;

/** Shared outer container padding and width for project pages. */
export const PROJECT_PAGE_CONTAINER_SX = {
  maxWidth: PROJECT_PAGE_MAX_WIDTH,
  width: "100%",
  mx: "auto",
  px: { xs: SPACING.lg, sm: SPACING.xxl },
  pt: { xs: SPACING.lg, sm: SPACING.xxl },
  pb: SPACING.xxxl
} as const;

export interface ProjectPageHeaderProps {
  /** Active project name shown above the title. */
  readonly kicker: string;
  /** Page heading rendered as h1. */
  readonly title: string;
  /** Concise one-line page description rendered in body secondary style. */
  readonly description?: string;
  /** Right-aligned actions slot. */
  readonly actions?: ReactNode;
  /** Render a single compact row (kicker + actions) on narrow mobile screens. */
  readonly compactMobile?: boolean;
}

const ProjectPageHeaderInternal = ({
  kicker,
  title,
  description,
  actions,
  compactMobile = false
}: ProjectPageHeaderProps) => (
  <FlexRow
    align={compactMobile || !description ? "center" : "flex-start"}
    justify="space-between"
    gap={SPACING.lg}
    wrap
  >
    {compactMobile ? (
      <Box className="nt-web-project-page-header-2e8e93-sx-1">
        {kicker}
      </Box>
    ) : (
      <FlexColumn gap={SPACING.xs} className="nt-web-project-page-header-2e8e93-sx-2">
        <Box className="nt-web-project-page-header-2e8e93-sx-3">{kicker}</Box>
        <Text component="h1" size="big">
          {title}
        </Text>
        {description ? (
          <Text component="p" size="normal" color="secondary" className="nt-web-project-page-header-2e8e93-sx-4">
            {description}
          </Text>
        ) : null}
      </FlexColumn>
    )}
    {actions ? (
      <FlexRow align="center" gap={SPACING.sm} wrap className="nt-web-project-page-header-2e8e93-sx-5">
        {actions}
      </FlexRow>
    ) : null}
  </FlexRow>
);

export const ProjectPageHeader = memo(ProjectPageHeaderInternal);
export default ProjectPageHeader;
