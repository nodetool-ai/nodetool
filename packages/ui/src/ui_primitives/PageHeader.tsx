/**
 * PageHeader
 *
 * The title block of a full page: an optional icon, a `h1` title, a subtitle
 * and a row of actions on the right. Three looks share one structure:
 *
 * - `hero`: the manager strip with a tinted icon chip, a soft gradient and a
 *   rule below. `PageLayout` renders this one.
 * - `bar`: the same strip without the gradient, with the icon unframed.
 * - `plain`: no padding, rule or background. The caller places it and sets
 *   spacing through `sx`.
 */

import React, { memo } from "react";
import { useTranslation } from "react-i18next";
import { Box as MuiBox } from "@mui/material";
import { useTheme, type SxProps, type Theme } from "@mui/material/styles";
import { OpenInNewIcon } from "../icons.js";
import { docsLink, type DocsTopic } from "../utils/docsLinks.js";
import { hasEmotionClassName, joinClassNames } from "./Box.js";
import { EditorButton } from "../editor_ui/index.js";
import { FlexColumn } from "./FlexColumn.js";
import { FlexRow } from "./FlexRow.js";
import { SPACING, getSpacingPx } from "./spacing.js";

export type PageHeaderVariant = "hero" | "bar" | "plain";

export interface PageHeaderProps {
  /** Page title, rendered as the page's `h1`. */
  title: React.ReactNode;
  /** One line under the title. */
  subtitle?: React.ReactNode;
  /** Icon before the title. `hero` frames it in a tinted chip. */
  icon?: React.ReactNode;
  /** Controls on the right edge. */
  actions?: React.ReactNode;
  /** Documentation page for this surface, rendered as a button after `actions`. */
  docsTopic?: DocsTopic;
  /** Escape hatch for a docs link outside the registry. */
  docsUrl?: string;
  docsLabel?: string;
  /**
   * @default "hero"
   */
  variant?: PageHeaderVariant;
  /** Hide the subtitle below the `md` breakpoint to save room on phones. */
  hideSubtitleOnMobile?: boolean;
  /** Keep the title on one line and cut it with an ellipsis. */
  truncateTitle?: boolean;
  className?: string;
  sx?: SxProps<Theme>;
}

const variantFallbackSx = (theme: Theme, variant: PageHeaderVariant) => {
  if (variant === "hero") {
    return {
      padding: theme.spacing(2.5, 4),
      borderBottom: `1px solid ${theme.vars.palette.divider}`,
      background: `linear-gradient(180deg, ${theme.vars.palette.background.paper} 0%, ${theme.vars.palette.background.default} 100%)`,
      [theme.breakpoints.down("sm")]: { padding: theme.spacing(1.5, 2) }
    };
  }
  if (variant === "bar") {
    return {
      padding: `${getSpacingPx(SPACING.xl)} ${getSpacingPx(SPACING.xxl)}`,
      borderBottom: `1px solid ${theme.vars.palette.divider}`,
      [theme.breakpoints.down("md")]: { padding: getSpacingPx(SPACING.lg) }
    };
  }
  return {};
};

const MuiPageHeaderRoot: React.FC<{
  variant: PageHeaderVariant;
  className?: string;
  sx?: SxProps<Theme>;
  children: React.ReactNode;
}> = ({ variant, className, sx, children }) => {
  const theme = useTheme();
  return (
    <MuiBox
      component="header"
      className={joinClassNames("page-header", className)}
      sx={[
        {
          display: "flex",
          alignItems: "center",
          gap: theme.spacing(variant === "hero" ? 2 : 1.5),
          flexShrink: 0,
          minWidth: 0,
          ...variantFallbackSx(theme, variant)
        },
        ...(Array.isArray(sx) ? sx : sx ? [sx] : [])
      ]}
    >
      {children}
    </MuiBox>
  );
};

export const PageHeader = memo(function PageHeader({
  title,
  subtitle,
  icon,
  actions,
  docsTopic,
  docsUrl,
  docsLabel,
  variant = "hero",
  hideSubtitleOnMobile = false,
  truncateTitle = false,
  className,
  sx
}: PageHeaderProps) {
  const { t } = useTranslation();
  const resolvedDocsUrl = docsTopic ? docsLink(docsTopic) : docsUrl;
  const resolvedDocsLabel =
    docsLabel ?? t("i18n-next96.uiPrimitives.pageHeader.documentation");

  const inner = (
    <>
      {icon && (
        <span
          className={joinClassNames(
            "nt-page-header__icon",
            `nt-page-header__icon--${variant}`,
            "page-header-icon"
          )}
        >
          {icon}
        </span>
      )}
      <FlexColumn
        className="nt-page-header__titles page-header-titles"
        gap={0}
      >
        <h1
          className={joinClassNames(
            "nt-page-header__title page-header-title",
            truncateTitle &&
              "nt-page-header__title--truncate page-header-title--truncate"
          )}
        >
          {title}
        </h1>
        {subtitle && (
          <div
            className={joinClassNames(
              "nt-page-header__subtitle page-header-subtitle",
              hideSubtitleOnMobile &&
                "nt-page-header__subtitle--hide-mobile page-header-subtitle--hide-mobile"
            )}
          >
            {subtitle}
          </div>
        )}
      </FlexColumn>
      {(resolvedDocsUrl || actions) && (
        <FlexRow
          className={joinClassNames(
            "nt-page-header__actions page-header-actions",
            variant === "plain" && "nt-page-header__actions--plain"
          )}
        >
          {actions}
          {resolvedDocsUrl && (
            <EditorButton
              variant="outlined"
              density="normal"
              endIcon={<OpenInNewIcon />}
              onClick={() =>
                window.open(resolvedDocsUrl, "_blank", "noopener,noreferrer")
              }
            >
              {resolvedDocsLabel}
            </EditorButton>
          )}
        </FlexRow>
      )}
    </>
  );

  if (sx !== undefined || hasEmotionClassName(className)) {
    return (
      <MuiPageHeaderRoot variant={variant} className={className} sx={sx}>
        {inner}
      </MuiPageHeaderRoot>
    );
  }

  return (
    <header
      className={joinClassNames(
        "nt-page-header",
        `nt-page-header--${variant}`,
        "page-header",
        className
      )}
    >
      {inner}
    </header>
  );
});

PageHeader.displayName = "PageHeader";
