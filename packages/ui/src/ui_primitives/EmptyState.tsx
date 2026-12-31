import React, { memo, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "../editor_ui/editorUtils.js";
import {
  CloudOffOutlinedIcon,
  ErrorOutlineOutlinedIcon,
  FolderOffOutlinedIcon,
  InboxOutlinedIcon,
  SearchOffOutlinedIcon
} from "../icons.js";

type EmptyStateSize = "small" | "medium" | "large";

export type EmptyStateVariant = "empty" | "no-results" | "no-data" | "offline" | "error";

export interface EmptyStateProps {
  /** Visual variant */
  variant?: EmptyStateVariant;
  /** Custom icon to display */
  icon?: React.ReactNode;
  /** Title text */
  title?: string;
  /** Description text or element */
  description?: React.ReactNode;
  /** Action button text */
  actionText?: string;
  /** Action button callback */
  onAction?: () => void;
  /** Size of the empty state */
  size?: EmptyStateSize;
  /** Custom class name */
  className?: string;
  /** Inline styles */
  style?: CSSProperties;
}

const defaultContent = {
  empty: {
    icon: <InboxOutlinedIcon className="empty-icon" />,
    titleKey: "empty.title",
    descriptionKey: "empty.description"
  },
  "no-results": {
    icon: <SearchOffOutlinedIcon className="empty-icon" />,
    titleKey: "noResults.title",
    descriptionKey: "noResults.description"
  },
  "no-data": {
    icon: <FolderOffOutlinedIcon className="empty-icon" />,
    titleKey: "noData.title",
    descriptionKey: "noData.description"
  },
  offline: {
    icon: <CloudOffOutlinedIcon className="empty-icon" />,
    titleKey: "offline.title",
    descriptionKey: "offline.description"
  },
  error: {
    icon: <ErrorOutlineOutlinedIcon className="empty-icon" />,
    titleKey: "error.title",
    descriptionKey: "error.description"
  }
} satisfies Record<
  EmptyStateVariant,
  { icon: React.ReactNode; titleKey: string; descriptionKey: string }
>;

export const EmptyState: React.FC<EmptyStateProps> = memo(
  ({
    variant = "empty",
    icon,
    title,
    description,
    actionText,
    onAction,
    size = "medium",
    className,
    style
  }) => {
    const { t } = useTranslation();
    const defaults = defaultContent[variant];

    const displayIcon = icon || defaults.icon;
    const displayTitle =
      title || t(`i18n-next85.uiPrimitives.emptyState.${defaults.titleKey}`);
    // The variant's description belongs to the variant's title. A caller with
    // its own title gets only the description it passes.
    const displayDescription =
      description ||
      (title
        ? undefined
        : t(`i18n-next85.uiPrimitives.emptyState.${defaults.descriptionKey}`));

    const TitleTag = size === "small" ? "p" : size === "large" ? "h5" : "h6";

    return (
      <div
        className={cn(
          "nt-empty-state",
          `nt-empty-state--${size}`,
          "empty-state",
          className
        )}
        style={style}
        role="status"
        aria-live="polite"
      >
        {displayIcon}
        <TitleTag className="nt-empty-state-title empty-title">
          {displayTitle}
        </TitleTag>
        {displayDescription && (
          <div className="nt-empty-state-description empty-description">
            {displayDescription}
          </div>
        )}
        {actionText && onAction && (
          <button
            type="button"
            onClick={onAction}
            className={cn(
              "nt-empty-state-action",
              `nt-empty-state-action--${size}`,
              "empty-action"
            )}
          >
            {actionText}
          </button>
        )}
      </div>
    );
  }
);

EmptyState.displayName = "EmptyState";

export default EmptyState;
