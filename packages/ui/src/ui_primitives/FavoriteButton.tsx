/**
 * FavoriteButton
 *
 * A standardized favorite/star/bookmark toggle icon button styled via
 * `@layer nt.components`.
 */

import React, { useCallback, memo } from "react";
import { useTranslation } from "react-i18next";
import { Tooltip } from "./Tooltip.js";
import {
  BookmarkBorderIcon,
  BookmarkIcon,
  FavoriteBorderIcon,
  FavoriteIcon,
  StarBorderIcon,
  StarIcon
} from "../icons.js";
import { TOOLTIP_ENTER_DELAY } from "../tooltipDelays.js";
import { editorClassNames, cn } from "../editor_ui/editorUtils.js";

export interface FavoriteButtonProps {
  /** Whether the item is favorited */
  isFavorite: boolean;
  /** Callback when favorite state changes */
  onToggle: (isFavorite: boolean) => void;
  /** Icon variant */
  variant?: "star" | "heart" | "bookmark";
  /** Button size */
  buttonSize?: "small" | "medium" | "large";
  /** Tooltip text when not favorited */
  addTooltip?: string;
  /** Tooltip text when favorited */
  removeTooltip?: string;
  /** Whether to stop event propagation */
  stopPropagation?: boolean;
  /** Disabled state */
  disabled?: boolean;
  /** Custom class name */
  className?: string;
}

export const FavoriteButton: React.FC<FavoriteButtonProps> = ({
  isFavorite,
  onToggle,
  variant = "star",
  buttonSize = "small",
  addTooltip,
  removeTooltip,
  stopPropagation = true,
  disabled = false,
  className
}) => {
  const { t } = useTranslation();
  const resolvedAddTooltip = addTooltip ?? t("i18n-next96.uiPrimitives.favoriteButton.add");
  const resolvedRemoveTooltip = removeTooltip ?? t("i18n-next96.uiPrimitives.favoriteButton.remove");

  const handleClick = useCallback(
    (e: React.MouseEvent) => {
      if (stopPropagation) {
        e.stopPropagation();
      }
      onToggle(!isFavorite);
    },
    [isFavorite, onToggle, stopPropagation]
  );

  const getIcon = () => {
    const iconSize = buttonSize === "small" ? "sm" : buttonSize === "medium" ? "md" : "lg";
    switch (variant) {
      case "heart":
        return isFavorite ? <FavoriteIcon size={iconSize} /> : <FavoriteBorderIcon size={iconSize} />;
      case "bookmark":
        return isFavorite ? <BookmarkIcon size={iconSize} /> : <BookmarkBorderIcon size={iconSize} />;
      case "star":
      default:
        return isFavorite ? <StarIcon size={iconSize} /> : <StarBorderIcon size={iconSize} />;
    }
  };

  const label = isFavorite ? resolvedRemoveTooltip : resolvedAddTooltip;

  return (
    <Tooltip title={label} enterDelay={TOOLTIP_ENTER_DELAY}>
      <span className="nt-action-icon-btn-wrap">
        <button
          type="button"
          className={cn(
            "nt-favorite-btn",
            `nt-favorite-btn--size-${buttonSize}`,
            `nt-favorite-btn--variant-${variant}`,
            isFavorite && "nt-favorite-btn--active",
            editorClassNames.nodrag,
            "favorite-button",
            className
          )}
          onClick={handleClick}
          disabled={disabled}
          aria-label={label}
          aria-pressed={isFavorite}
        >
          {getIcon()}
        </button>
      </span>
    </Tooltip>
  );
};

export default memo(FavoriteButton);
