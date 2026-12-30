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
 *   spacing through `className` or `style`.
 */

import React, { memo } from "react";
import { useTranslation } from "react-i18next";
import { OpenInNewIcon } from "../icons.js";
import { docsLink, type DocsTopic } from "../utils/docsLinks.js";
import { joinClassNames } from "./Box.js";
import { EditorButton } from "../editor_ui/index.js";
import { FlexColumn } from "./FlexColumn.js";
import { FlexRow } from "./FlexRow.js";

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
  style?: React.CSSProperties;
}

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
  style
}: PageHeaderProps) {
  const { t } = useTranslation();
  const resolvedDocsUrl = docsTopic ? docsLink(docsTopic) : docsUrl;
  const resolvedDocsLabel =
    docsLabel ?? t("i18n-next96.uiPrimitives.pageHeader.documentation");

  return (
    <header
      className={joinClassNames(
        "nt-page-header",
        `nt-page-header--${variant}`,
        "page-header",
        className
      )}
      style={style}
    >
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
    </header>
  );
});

PageHeader.displayName = "PageHeader";
