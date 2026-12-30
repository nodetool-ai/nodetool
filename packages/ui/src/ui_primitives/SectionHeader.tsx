/**
 * SectionHeader Component
 *
 * A consistent section header with title and optional action area.
 */

import React from "react";
import { type BoxProps, joinClassNames } from "./Box.js";

export interface SectionHeaderProps extends BoxProps {
  /** Section title text */
  title: string;
  /** Optional subtitle/description */
  subtitle?: string;
  /** Item count shown after the title in caption style */
  count?: React.ReactNode;
  /** Heading element for the title. Defaults to a paragraph. */
  titleComponent?: "h2" | "h3" | "h4" | "p" | "span";
  /** Action element(s) rendered on the right side */
  action?: React.ReactNode;
  /** Size variant */
  size?: "small" | "medium" | "large";
  /** Uppercase title (medium and large; small is always uppercase) */
  uppercase?: boolean;
}

/**
 * SectionHeader - A titled header with optional action area
 */
export const SectionHeader: React.FC<SectionHeaderProps> = ({
  title,
  subtitle,
  count,
  action,
  size = "medium",
  uppercase = false,
  titleComponent = "p",
  className,
  component,
  ...rest
}) => {
  const TitleTag = titleComponent;

  return React.createElement(
    component ?? "div",
    {
      className: joinClassNames(
        "nt-section-header",
        `nt-section-header--${size}`,
        className
      ),
      ...rest
    },
    <>
      <div className="nt-section-header__main">
        <div className="nt-section-header__title-row">
          <TitleTag
            className={joinClassNames(
              "nt-section-header__title",
              `nt-section-header__title--${size}`,
              uppercase &&
                size !== "small" &&
                "nt-section-header__title--uppercase",
              "section-header-title"
            )}
          >
            {title}
          </TitleTag>
          {count !== undefined && count !== null && (
            <span className="nt-section-header__count section-header-count">
              {count}
            </span>
          )}
        </div>
        {subtitle && <p className="nt-section-header__subtitle">{subtitle}</p>}
      </div>
      {action && (
        <div className="nt-section-header__action section-header-action">
          {action}
        </div>
      )}
    </>
  );
};

SectionHeader.displayName = "SectionHeader";
