import React, { Fragment, memo, useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { Tooltip } from "./Tooltip.js";
import {
  ChevronRightIcon,
  FolderOutlinedIcon,
  HomeIcon,
  MoreHorizIcon,
  NavigateNextIcon
} from "../icons.js";
import { TOOLTIP_ENTER_DELAY } from "../tooltipDelays.js";
import { joinClassNames } from "./Box.js";

export interface BreadcrumbItem {
  /** Label to display */
  label: string;
  /** Path or identifier */
  path?: string;
  /** Optional icon */
  icon?: React.ReactNode;
  /** Tooltip text */
  tooltip?: string;
}

export interface BreadcrumbsProps {
  /** Array of breadcrumb items */
  items: BreadcrumbItem[];
  /** Callback when a breadcrumb is clicked */
  onNavigate?: (item: BreadcrumbItem, index: number) => void;
  /** Whether to show home icon for first item */
  showHomeIcon?: boolean;
  /** Whether to show folder icons */
  showFolderIcons?: boolean;
  /** Separator style */
  separator?: "arrow" | "chevron" | "slash";
  /** Max items to show before collapsing */
  maxItems?: number;
  /** Additional className */
  className?: string;
}

const getSeparator = (type: BreadcrumbsProps["separator"]) => {
  switch (type) {
    case "chevron":
      return (
        <ChevronRightIcon
          className="nt-breadcrumbs__separator-glyph breadcrumb-separator"
          size="sm"
          aria-hidden="true"
        />
      );
    case "slash":
      return (
        <span
          className="nt-breadcrumbs__separator-glyph breadcrumb-separator"
          aria-hidden="true"
        >
          /
        </span>
      );
    case "arrow":
    default:
      return (
        <NavigateNextIcon
          className="nt-breadcrumbs__separator-glyph breadcrumb-separator"
          size="sm"
          aria-hidden="true"
        />
      );
  }
};

const BreadcrumbsInternal: React.FC<BreadcrumbsProps> = ({
  items,
  onNavigate,
  showHomeIcon = false,
  showFolderIcons = false,
  separator = "arrow",
  maxItems,
  className
}) => {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);

  const handleClick = useCallback(
    (e: React.MouseEvent<HTMLAnchorElement>) => {
      e.preventDefault();
      const index = Number(e.currentTarget.dataset.index);
      const item = items[index];
      if (item) {
        onNavigate?.(item, index);
      }
    },
    [items, onNavigate]
  );

  const getIcon = (item: BreadcrumbItem, index: number) => {
    if (item.icon) {
      return item.icon;
    }
    if (showHomeIcon && index === 0) {
      return <HomeIcon className="nt-breadcrumbs__icon breadcrumb-icon" aria-hidden="true" />;
    }
    if (showFolderIcons && index > 0) {
      return (
        <FolderOutlinedIcon
          className="nt-breadcrumbs__icon breadcrumb-icon"
          aria-hidden="true"
        />
      );
    }
    return null;
  };

  const shouldCollapse =
    maxItems !== undefined && maxItems >= 2 && items.length > maxItems && !expanded;

  const renderEntry = (item: BreadcrumbItem, index: number) => {
    const isLast = index === items.length - 1;
    const icon = getIcon(item, index);

    if (isLast) {
      return (
        <span
          className="nt-breadcrumbs__current breadcrumb-current"
          aria-current="page"
        >
          {icon}
          {item.label}
        </span>
      );
    }

    const linkContent = (
      <a
        className="nt-breadcrumbs__link breadcrumb-link"
        href={item.path || "#"}
        data-index={index}
        onClick={handleClick}
      >
        {icon}
        {item.label}
      </a>
    );

    if (item.tooltip) {
      return (
        <Tooltip title={item.tooltip} enterDelay={TOOLTIP_ENTER_DELAY}>
          {linkContent}
        </Tooltip>
      );
    }

    return linkContent;
  };

  const entries: Array<{ key: string | number; node: React.ReactNode }> = [];
  if (shouldCollapse) {
    const first = items[0];
    const lastIndex = items.length - 1;
    const last = items[lastIndex];
    entries.push({ key: first.path || 0, node: renderEntry(first, 0) });
    entries.push({
      key: "__collapse__",
      node: (
        <button
          type="button"
          className="nt-breadcrumbs__expand"
          aria-label="Show path"
          onClick={() => setExpanded(true)}
        >
          <MoreHorizIcon size="sm" aria-hidden="true" />
        </button>
      )
    });
    entries.push({ key: last.path || lastIndex, node: renderEntry(last, lastIndex) });
  } else {
    items.forEach((item, index) => {
      entries.push({ key: item.path || index, node: renderEntry(item, index) });
    });
  }

  return (
    <div
      className={joinClassNames(
        "nt-breadcrumbs-wrapper breadcrumbs-wrapper nodrag",
        className
      )}
    >
      <nav
        className="nt-breadcrumbs"
        aria-label={t("i18n-next88.breadcrumbs.label")}
      >
        <ol className="nt-breadcrumbs__list">
          {entries.map((entry, idx) => (
            <Fragment key={entry.key}>
              {idx > 0 && (
                <li aria-hidden="true" className="nt-breadcrumbs__separator">
                  {getSeparator(separator)}
                </li>
              )}
              <li className="nt-breadcrumbs__item">{entry.node}</li>
            </Fragment>
          ))}
        </ol>
      </nav>
    </div>
  );
};

export const Breadcrumbs = memo(BreadcrumbsInternal);

Breadcrumbs.displayName = "Breadcrumbs";

export default Breadcrumbs;
