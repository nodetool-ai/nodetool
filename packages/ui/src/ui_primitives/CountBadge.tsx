import React, { memo } from "react";
import { useTranslation } from "react-i18next";
import { Box as MuiBox, type BadgeProps } from "@mui/material";
import type { BoxProps } from "./Box.js";
import { hasEmotionClassName, joinClassNames } from "./Box.js";
import { SPACING, getSpacingPx } from "./spacing.js";
import { BORDER_RADIUS } from "./tokens.js";
import { Tooltip } from "./Tooltip.js";
import { TOOLTIP_ENTER_DELAY } from "../tooltipDelays.js";

export interface CountBadgeProps {
  /** The count to display */
  count: number;
  /** Maximum count to show (displays "max+" for higher values) */
  max?: number;
  /** Badge color */
  color?: "primary" | "secondary" | "error" | "info" | "success" | "warning";
  /** Whether to show zero values */
  showZero?: boolean;
  /** Whether the badge is a dot instead of a number */
  dot?: boolean;
  /** Position of the badge */
  anchorOrigin?: BadgeProps["anchorOrigin"];
  /** Tooltip text */
  tooltip?: string;
  /** Size variant */
  size?: "small" | "medium";
  /** Whether to animate on change */
  animate?: boolean;
  /**
   * Element to anchor the badge to. Without children the badge is a
   * standalone pill: place it with `sx`, e.g. absolute at a button's corner.
   */
  children?: React.ReactNode;
  /** Style overrides, applied to a standalone badge (no children). */
  sx?: BoxProps["sx"];
  /** Additional className */
  className?: string;
  /** Custom aria-label to override the default generated one */
  ariaLabel?: string;
}

const CountBadgeInternal: React.FC<CountBadgeProps> = ({
  count,
  max = 99,
  color = "error",
  showZero = false,
  dot = false,
  anchorOrigin = { vertical: "top", horizontal: "right" },
  tooltip,
  size = "medium",
  animate = true,
  children,
  sx,
  className,
  ariaLabel
}) => {
  const { t } = useTranslation();

  const getAriaLabel = () => {
    if (ariaLabel) {
      return ariaLabel;
    }
    if (tooltip) {
      return tooltip;
    }
    if (!showZero && count === 0) {
      return undefined;
    }
    if (dot) {
      return t("i18n-next92.countBadge.notificationNew", { count: 1 });
    }
    return count > max
      ? t("i18n-next92.countBadge.notificationMax", { max })
      : t("i18n-next92.countBadge.notificationNew", { count });
  };

  const formattedCount = dot ? null : count > max ? `${max}+` : count;

  if (children === undefined) {
    if (!showZero && count === 0) {
      return null;
    }
    if (sx !== undefined || hasEmotionClassName(className)) {
      const side = getSpacingPx(
        dot ? SPACING.md : size === "small" ? SPACING.xl : SPACING.xl + SPACING.xs
      );
      return (
        <MuiBox
          component="span"
          className={className}
          role={ariaLabel ? "img" : undefined}
          aria-label={ariaLabel}
          aria-hidden={ariaLabel ? undefined : true}
          sx={[
            {
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              boxSizing: "border-box",
              minWidth: side,
              height: side,
              px: dot ? SPACING.none : SPACING.xs,
              borderRadius: BORDER_RADIUS.pill,
              bgcolor: `${color}.main`,
              color: `${color}.contrastText`,
              fontSize: "var(--fontSizeSmaller)",
              fontWeight: 600,
              lineHeight: 1,
              flexShrink: 0
            },
            ...(Array.isArray(sx) ? sx : [sx])
          ]}
        >
          {formattedCount}
        </MuiBox>
      );
    }

    return (
      <span
        className={joinClassNames(
          "nt-count-badge-pill",
          `nt-count-badge--color-${color}`,
          `nt-count-badge--${size}`,
          dot && "nt-count-badge--dot",
          className
        )}
        role={ariaLabel ? "img" : undefined}
        aria-label={ariaLabel}
        aria-hidden={ariaLabel ? undefined : true}
      >
        {formattedCount}
      </span>
    );
  }

  const invisible = !showZero && count === 0;
  const vertical = anchorOrigin?.vertical ?? "top";
  const horizontal = anchorOrigin?.horizontal ?? "right";

  const badgeContent = (
    <span
      className={joinClassNames(
        "nt-count-badge notification-badge",
        size,
        dot && "dot",
        animate && "nt-count-badge--animated"
      )}
      aria-label={getAriaLabel()}
    >
      {children}
      <span
        className={joinClassNames(
          "nt-count-badge__badge",
          `nt-count-badge--color-${color}`,
          `nt-count-badge__badge--${size}`,
          dot && "nt-count-badge__badge--dot",
          `nt-count-badge__badge--${vertical}-${horizontal}`,
          invisible && "nt-count-badge__badge--invisible"
        )}
      >
        {formattedCount}
      </span>
    </span>
  );

  return (
    <div
      className={joinClassNames(
        "nt-count-badge-wrapper notification-badge-wrapper nodrag",
        className
      )}
    >
      {tooltip ? (
        <Tooltip title={tooltip} enterDelay={TOOLTIP_ENTER_DELAY}>
          {badgeContent}
        </Tooltip>
      ) : (
        badgeContent
      )}
    </div>
  );
};

const CountBadge = memo(CountBadgeInternal);

CountBadge.displayName = "CountBadge";

export { CountBadge };
export default CountBadge;
